package com.geminismtp.connector.imap

import com.geminismtp.connector.data.ImapAccount
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.Properties
import java.util.TimeZone
import javax.mail.Flags
import javax.mail.Folder
import javax.mail.Message
import javax.mail.Multipart
import javax.mail.Part
import javax.mail.Session
import javax.mail.Store
import javax.mail.UIDFolder
import javax.mail.internet.InternetAddress
import javax.mail.search.FlagTerm

data class FetchedEmailSummary(
    val accountLabel: String,
    val accountEmail: String,
    val messageUid: String,
    val sender: String,
    val subject: String,
    val receivedAtIso: String,
    val snippet: String,
)

data class FetchedEmailDetail(
    val accountLabel: String,
    val accountEmail: String,
    val messageUid: String,
    val sender: String,
    val subject: String,
    val receivedAtIso: String,
    val body: String,
)

/**
 * Lightweight, short-lived IMAPS client tailored for cPanel/Dovecot servers.
 * Always opens a connection, performs the single operation, and closes Folder + Store
 * in a finally block to respect cPanel per-IP / per-account IMAP connection limits.
 */
class ImapEmailClient {

    /**
     * Verifies that the account can authenticate and open INBOX read-only.
     * Returns the current unread count on success.
     */
    fun testConnection(account: ImapAccount): Result<Int> = runCatching {
        withInbox(account, Folder.READ_ONLY) { folder ->
            folder.unreadMessageCount
        }
    }

    /**
     * Fetches up to [maxPerAccount] newest unread messages from each target account.
     */
    fun fetchUnread(
        accounts: List<ImapAccount>,
        maxPerAccount: Int,
    ): List<FetchedEmailSummary> {
        val results = mutableListOf<FetchedEmailSummary>()
        for (account in accounts) {
            try {
                val accountMessages = withInbox(account, Folder.READ_ONLY) { folder ->
                    val uidFolder = folder as? UIDFolder
                        ?: error("IMAP server for ${account.label} does not support UIDs.")
                    val unread = folder.search(FlagTerm(Flags(Flags.Flag.SEEN), false))
                    // Take newest messages first
                    unread.reversed().take(maxPerAccount).map { msg ->
                        val uid = uidFolder.getUID(msg)
                        val bodyText = extractReadableText(msg)
                        FetchedEmailSummary(
                            accountLabel = account.label,
                            accountEmail = account.email,
                            messageUid = uid.toString(),
                            sender = formatSender(msg),
                            subject = msg.subject?.trim().orEmpty().ifEmpty { "(No subject)" },
                            receivedAtIso = formatIsoDate(msg.receivedDate ?: msg.sentDate),
                            snippet = EmailTextSanitizer.toSnippet(bodyText, MAX_SNIPPET_CHARS),
                        )
                    }
                }
                results.addAll(accountMessages)
            } catch (e: Exception) {
                // Report per-account connectivity error as a synthetic item so one failing account
                // does not break Gemini's daily report across the remaining accounts.
                results.add(
                    FetchedEmailSummary(
                        accountLabel = account.label,
                        accountEmail = account.email,
                        messageUid = "error",
                        sender = "System",
                        subject = "Could not connect to ${account.label}",
                        receivedAtIso = formatIsoDate(Date()),
                        snippet = e.message ?: e.javaClass.simpleName,
                    )
                )
            }
        }
        return results
    }

    /**
     * Fetches the full plain-text body (truncated to [MAX_BODY_CHARS]) of a single email by UID
     * without marking it as read.
     */
    fun fetchEmailDetail(account: ImapAccount, messageUid: String): FetchedEmailDetail {
        val uid = messageUid.trim().toLongOrNull()
            ?: throw IllegalArgumentException("Invalid messageUid: $messageUid")

        return withInbox(account, Folder.READ_ONLY) { folder ->
            val uidFolder = folder as? UIDFolder
                ?: error("IMAP server for ${account.label} does not support UIDs.")
            val msg = uidFolder.getMessageByUID(uid)
                ?: throw NoSuchElementException("Message UID $uid not found in ${account.label}.")
            val bodyText = extractReadableText(msg)
            FetchedEmailDetail(
                accountLabel = account.label,
                accountEmail = account.email,
                messageUid = uid.toString(),
                sender = formatSender(msg),
                subject = msg.subject?.trim().orEmpty().ifEmpty { "(No subject)" },
                receivedAtIso = formatIsoDate(msg.receivedDate ?: msg.sentDate),
                body = EmailTextSanitizer.toSnippet(bodyText, MAX_BODY_CHARS),
            )
        }
    }

    /**
     * Marks a specific message as read (\Seen) by IMAP UID.
     */
    fun markSeen(account: ImapAccount, messageUid: String) {
        val uid = messageUid.trim().toLongOrNull()
            ?: throw IllegalArgumentException("Invalid messageUid: $messageUid")

        withInbox(account, Folder.READ_WRITE) { folder ->
            val uidFolder = folder as? UIDFolder
                ?: error("IMAP server for ${account.label} does not support UIDs.")
            val msg = uidFolder.getMessageByUID(uid)
                ?: throw NoSuchElementException("Message UID $uid not found in ${account.label}.")
            msg.setFlag(Flags.Flag.SEEN, true)
        }
    }

    private fun <T> withInbox(account: ImapAccount, openMode: Int, block: (Folder) -> T): T {
        val protocol = if (account.useSsl) "imaps" else "imap"
        val props = Properties().apply {
            put("mail.store.protocol", protocol)
            put("mail.$protocol.host", account.host)
            put("mail.$protocol.port", account.port.toString())
            put("mail.$protocol.connectiontimeout", TIMEOUT_MS)
            put("mail.$protocol.timeout", TIMEOUT_MS)
            put("mail.$protocol.writetimeout", TIMEOUT_MS)
            if (account.useSsl) {
                put("mail.imaps.ssl.enable", "true")
            } else {
                put("mail.imap.starttls.enable", "true")
            }
            // Prevent reading a message from implicitly marking it \Seen when using PEEK
            put("mail.$protocol.peek", "true")
        }

        val session = Session.getInstance(props)
        var store: Store? = null
        var folder: Folder? = null
        try {
            store = session.getStore(protocol)
            store.connect(account.host, account.port, account.email, account.password)
            folder = store.getFolder("INBOX")
            folder.open(openMode)
            return block(folder)
        } finally {
            try {
                if (folder != null && folder.isOpen) {
                    folder.close(false)
                }
            } catch (_: Exception) {
            }
            try {
                store?.close()
            } catch (_: Exception) {
            }
        }
    }

    private fun formatSender(message: Message): String {
        val from = message.from?.firstOrNull() ?: return "Unknown sender"
        return if (from is InternetAddress) {
            val personal = from.personal?.trim()
            if (!personal.isNullOrEmpty()) "$personal <${from.address}>" else from.address
        } else {
            from.toString()
        }
    }

    private fun formatIsoDate(date: Date?): String {
        if (date == null) return ""
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(date)
    }

    private fun extractReadableText(part: Part): String {
        return when {
            part.isMimeType("text/plain") -> part.content?.toString().orEmpty()
            part.isMimeType("text/html") -> EmailTextSanitizer.stripHtml(part.content?.toString().orEmpty())
            part.isMimeType("multipart/*") -> {
                val multipart = part.content as? Multipart ?: return ""
                var htmlFallback = ""
                for (i in 0 until multipart.count) {
                    val bodyPart = multipart.getBodyPart(i)
                    if (Part.ATTACHMENT.equals(bodyPart.disposition, ignoreCase = true)) continue
                    if (bodyPart.isMimeType("text/plain")) {
                        val text = bodyPart.content?.toString().orEmpty()
                        if (text.isNotBlank()) return text
                    } else if (bodyPart.isMimeType("text/html") && htmlFallback.isBlank()) {
                        htmlFallback = EmailTextSanitizer.stripHtml(bodyPart.content?.toString().orEmpty())
                    } else if (bodyPart.isMimeType("multipart/*")) {
                        val nested = extractReadableText(bodyPart)
                        if (nested.isNotBlank()) return nested
                    }
                }
                htmlFallback
            }
            else -> ""
        }
    }

    companion object {
        private const val TIMEOUT_MS = "15000"
        private const val MAX_SNIPPET_CHARS = 300
        private const val MAX_BODY_CHARS = 4000
    }
}

object EmailTextSanitizer {
    private val STYLE_OR_SCRIPT = Regex("<(script|style)[^>]*>[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE)
    private val HTML_TAGS = Regex("<[^>]+>")
    private val WHITESPACE = Regex("\\s+")

    fun stripHtml(html: String): String {
        if (html.isBlank()) return ""
        return html
            .replace(STYLE_OR_SCRIPT, " ")
            .replace(HTML_TAGS, " ")
            .replace("&nbsp;", " ")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace(WHITESPACE, " ")
            .trim()
    }

    fun toSnippet(text: String, maxChars: Int): String {
        val collapsed = text.replace(WHITESPACE, " ").trim()
        if (collapsed.length <= maxChars) return collapsed
        return collapsed.take(maxChars - 1).trimEnd() + "…"
    }
}
