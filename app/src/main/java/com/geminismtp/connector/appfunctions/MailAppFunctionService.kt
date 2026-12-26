package com.geminismtp.connector.appfunctions

import androidx.annotation.RequiresApi
import androidx.appfunctions.AppFunctionDeclaration
import androidx.appfunctions.AppFunctionService
import androidx.appfunctions.AppFunctionServiceEntryPoint
import com.geminismtp.connector.data.AccountRepository
import com.geminismtp.connector.imap.ImapEmailClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Exposes read-only email inspection and mark-as-read actions to Gemini via Jetpack AppFunctions.
 * KSP generates the concrete [MailAppFunctionService] class referenced in AndroidManifest.xml.
 */
@RequiresApi(36)
@AppFunctionServiceEntryPoint(
    serviceName = "MailAppFunctionService",
    appFunctionXmlFileName = "mail_app_functions",
)
abstract class BaseMailAppFunctionService : AppFunctionService() {

    private val accountRepo: AccountRepository by lazy { AccountRepository(applicationContext) }
    private val imapClient: ImapEmailClient by lazy { ImapEmailClient() }

    /**
     * List all configured email accounts (up to 10) available for reading and summarizing.
     *
     * @return A list of configured account labels, email addresses, and IMAP hosts.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun listEmailAccounts(): List<EmailAccountInfo> = withContext(Dispatchers.IO) {
        accountRepo.getAll().map { account ->
            EmailAccountInfo(
                label = account.label,
                email = account.email,
                host = account.host,
            )
        }
    }

    /**
     * Fetch unread emails from one configured email account, or across all configured accounts
     * when no accountLabel is provided. Use this for daily reports, inbox summaries, or checking
     * for urgent/important emails. Reading emails with this function does not mark them as read.
     *
     * @param accountLabel Optional friendly account label (e.g. "Work", "Support") or email address.
     * Leave blank or omit to check all configured accounts.
     * @param maxPerAccount Maximum number of newest unread messages to return per account.
     * Defaults to 10 if 0 or omitted, capped at 50 per account.
     * @return A list of unread email summaries containing messageUid, accountLabel, sender,
     * subject, receivedAtIso, and a text snippet.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getUnreadEmails(
        accountLabel: String? = null,
        maxPerAccount: Int = 0,
    ): List<EmailSummary> = withContext(Dispatchers.IO) {
        val limit = when {
            maxPerAccount <= 0 -> DEFAULT_MAX_PER_ACCOUNT
            maxPerAccount > HARD_MAX_PER_ACCOUNT -> HARD_MAX_PER_ACCOUNT
            else -> maxPerAccount
        }

        val targets = if (accountLabel.isNullOrBlank()) {
            accountRepo.getAll()
        } else {
            accountRepo.findByLabel(accountLabel)
        }

        if (targets.isEmpty()) {
            return@withContext emptyList()
        }

        imapClient.fetchUnread(targets, limit).map { item ->
            EmailSummary(
                accountLabel = item.accountLabel,
                accountEmail = item.accountEmail,
                messageUid = item.messageUid,
                sender = item.sender,
                subject = item.subject,
                receivedAtIso = item.receivedAtIso,
                snippet = item.snippet,
            )
        }
    }

    /**
     * Fetch the full readable text body of a specific email so Gemini can summarize it in detail.
     * Does not mark the email as read.
     *
     * @param accountLabel The friendly label (or email address) of the account containing the email.
     * @param messageUid The IMAP UID returned by getUnreadEmails.
     * @return The full readable plain-text email detail.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getEmailDetails(
        accountLabel: String,
        messageUid: String,
    ): EmailDetail = withContext(Dispatchers.IO) {
        val account = accountRepo.findByLabel(accountLabel).firstOrNull()
            ?: throw IllegalArgumentException("No configured account matches \"$accountLabel\".")

        val detail = imapClient.fetchEmailDetail(account, messageUid)
        EmailDetail(
            accountLabel = detail.accountLabel,
            accountEmail = detail.accountEmail,
            messageUid = detail.messageUid,
            sender = detail.sender,
            subject = detail.subject,
            receivedAtIso = detail.receivedAtIso,
            body = detail.body,
        )
    }

    /**
     * Mark a specific email as read (\Seen) on its IMAP server.
     * Only call this when the user explicitly asks to mark an email as read.
     *
     * @param accountLabel The friendly label (or email address) of the account containing the email.
     * @param messageUid The IMAP UID of the email to mark as read.
     * @return A result indicating whether the email was successfully marked as read.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun markEmailAsRead(
        accountLabel: String,
        messageUid: String,
    ): MarkReadResult = withContext(Dispatchers.IO) {
        val account = accountRepo.findByLabel(accountLabel).firstOrNull()
            ?: return@withContext MarkReadResult(
                success = false,
                message = "No configured account matches \"$accountLabel\".",
            )

        runCatching {
            imapClient.markSeen(account, messageUid)
        }.fold(
            onSuccess = {
                MarkReadResult(
                    success = true,
                    message = "Marked message $messageUid in ${account.label} as read.",
                )
            },
            onFailure = { error ->
                MarkReadResult(
                    success = false,
                    message = "Failed to mark message $messageUid in ${account.label} as read: ${error.message}",
                )
            },
        )
    }

    companion object {
        private const val DEFAULT_MAX_PER_ACCOUNT = 10
        private const val HARD_MAX_PER_ACCOUNT = 50
    }
}
