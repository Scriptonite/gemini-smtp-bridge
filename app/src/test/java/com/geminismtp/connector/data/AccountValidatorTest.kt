package com.geminismtp.connector.data

import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountValidatorTest {

    private fun sampleAccount(id: String, label: String): ImapAccount = ImapAccount(
        id = id,
        label = label,
        host = "mail.example.com",
        port = 993,
        email = "$label@example.com",
        password = "secret",
    )

    @Test
    fun acceptsValidNewAccount() {
        val error = AccountValidator.validate(
            account = sampleAccount("1", "Work"),
            existingAccounts = emptyList(),
        )
        assertNull(error)
    }

    @Test
    fun rejectsEleventhAccount() {
        val tenAccounts = (1..10).map { i -> sampleAccount("id_$i", "Account$i") }
        val error = AccountValidator.validate(
            account = sampleAccount("id_11", "Account11"),
            existingAccounts = tenAccounts,
        )
        assertNotNull(error)
        assertTrue(error!!.contains("10"))
    }

    @Test
    fun allowsEditingWhenAtTenAccounts() {
        val tenAccounts = (1..10).map { i -> sampleAccount("id_$i", "Account$i") }
        val edited = tenAccounts.first().copy(host = "imap.newhost.com")
        val error = AccountValidator.validate(
            account = edited,
            existingAccounts = tenAccounts,
        )
        assertNull(error)
    }

    @Test
    fun rejectsDuplicateLabelCaseInsensitive() {
        val existing = listOf(sampleAccount("1", "Support"))
        val error = AccountValidator.validate(
            account = sampleAccount("2", "support"),
            existingAccounts = existing,
        )
        assertNotNull(error)
    }

    @Test
    fun rejectsInvalidPort() {
        val invalid = sampleAccount("1", "Work").copy(port = 0)
        val error = AccountValidator.validate(invalid, emptyList())
        assertNotNull(error)
    }
}
