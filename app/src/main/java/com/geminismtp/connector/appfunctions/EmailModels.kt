package com.geminismtp.connector.appfunctions

import androidx.appfunctions.AppFunctionSerializable

/**
 * Summary of a configured email account (credentials are never exposed).
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class EmailAccountInfo(
    /** Friendly account label used to target this mailbox (e.g. "Work", "Support"). */
    val label: String,
    /** Email address for this account. */
    val email: String,
    /** IMAP server hostname. */
    val host: String,
)

/**
 * Summary of an unread email message returned to Gemini for daily reports and triage.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class EmailSummary(
    /** Friendly label of the account this email belongs to. */
    val accountLabel: String,
    /** Email address of the account this email belongs to. */
    val accountEmail: String,
    /** Stable IMAP UID for this message; pass this to getEmailDetails or markEmailAsRead. */
    val messageUid: String,
    /** Sender name and email address. */
    val sender: String,
    /** Email subject line. */
    val subject: String,
    /** UTC ISO-8601 timestamp when the email was received. */
    val receivedAtIso: String,
    /** Short plain-text preview of the email body. */
    val snippet: String,
)

/**
 * Full readable plain-text content of a single email message.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class EmailDetail(
    /** Friendly label of the account this email belongs to. */
    val accountLabel: String,
    /** Email address of the account this email belongs to. */
    val accountEmail: String,
    /** Stable IMAP UID for this message. */
    val messageUid: String,
    /** Sender name and email address. */
    val sender: String,
    /** Email subject line. */
    val subject: String,
    /** UTC ISO-8601 timestamp when the email was received. */
    val receivedAtIso: String,
    /** Plain-text body of the email (truncated for very long messages). */
    val body: String,
)

/**
 * Confirmation returned after attempting to mark an email as read.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class MarkReadResult(
    /** True if the message was successfully flagged as \Seen on the IMAP server. */
    val success: Boolean,
    /** Human-readable status message. */
    val message: String,
)
