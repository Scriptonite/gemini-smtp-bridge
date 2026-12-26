package com.geminismtp.connector.data

import java.util.UUID

/**
 * Configuration for a single IMAP email account (e.g. cPanel Dovecot on port 993 SSL/TLS).
 */
data class ImapAccount(
    val id: String = UUID.randomUUID().toString(),
    val label: String,
    val host: String,
    val port: Int = DEFAULT_IMAPS_PORT,
    val email: String,
    val password: String,
    val useSsl: Boolean = true,
) {
    companion object {
        const val MAX_ACCOUNTS = 10
        const val DEFAULT_IMAPS_PORT = 993
    }
}

object AccountValidator {
    /**
     * Validates an account before saving. Returns null if valid, or a user-friendly error message.
     */
    fun validate(
        account: ImapAccount,
        existingAccounts: List<ImapAccount>,
    ): String? {
        val isEditing = existingAccounts.any { it.id == account.id }
        if (!isEditing && existingAccounts.size >= ImapAccount.MAX_ACCOUNTS) {
            return "Maximum of ${ImapAccount.MAX_ACCOUNTS} accounts reached."
        }
        if (account.label.isBlank()) {
            return "Account label is required (e.g. Work, Support, Personal)."
        }
        val duplicateLabel = existingAccounts.any {
            it.id != account.id && it.label.equals(account.label.trim(), ignoreCase = true)
        }
        if (duplicateLabel) {
            return "An account with label \"${account.label.trim()}\" already exists."
        }
        if (account.host.isBlank()) {
            return "IMAP host is required (e.g. mail.yourdomain.com)."
        }
        if (account.port !in 1..65535) {
            return "Port must be between 1 and 65535 (typically 993 for IMAPS)."
        }
        if (account.email.isBlank() || !account.email.contains("@")) {
            return "A valid email address / username is required."
        }
        if (account.password.isBlank()) {
            return "Password or app password is required."
        }
        return null
    }
}
