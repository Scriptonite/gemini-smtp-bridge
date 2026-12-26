package com.geminismtp.connector.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject

/**
 * Stores up to [ImapAccount.MAX_ACCOUNTS] email account configurations in
 * Android Keystore-backed [EncryptedSharedPreferences].
 */
class AccountRepository(context: Context) {

    private val prefs: SharedPreferences = createEncryptedPrefs(context.applicationContext)

    fun getAll(): List<ImapAccount> {
        val raw = prefs.getString(KEY_ACCOUNTS_JSON, null) ?: return emptyList()
        return parseAccounts(raw)
    }

    fun findByLabel(label: String): List<ImapAccount> {
        val needle = label.trim()
        if (needle.isEmpty()) return getAll()
        return getAll().filter {
            it.label.equals(needle, ignoreCase = true) ||
                it.email.equals(needle, ignoreCase = true)
        }
    }

    /**
     * Adds or updates an account. Throws [IllegalArgumentException] if validation fails
     * (including exceeding the 10-account limit or duplicate labels).
     */
    fun upsert(account: ImapAccount): List<ImapAccount> {
        val current = getAll()
        val normalized = account.copy(
            label = account.label.trim(),
            host = account.host.trim(),
            email = account.email.trim(),
        )
        val validationError = AccountValidator.validate(normalized, current)
        require(validationError == null) { validationError ?: "Invalid account." }

        val updated = current.toMutableList()
        val existingIndex = updated.indexOfFirst { it.id == normalized.id }
        if (existingIndex >= 0) {
            updated[existingIndex] = normalized
        } else {
            updated.add(normalized)
        }
        persist(updated)
        return updated
    }

    fun delete(accountId: String): List<ImapAccount> {
        val updated = getAll().filterNot { it.id == accountId }
        persist(updated)
        return updated
    }

    private fun persist(accounts: List<ImapAccount>) {
        val json = serializeAccounts(accounts)
        prefs.edit().putString(KEY_ACCOUNTS_JSON, json).apply()
    }

    companion object {
        private const val PREFS_FILE = "gemini_smtp_connector_accounts"
        private const val KEY_ACCOUNTS_JSON = "accounts_json"

        private fun createEncryptedPrefs(context: Context): SharedPreferences {
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            return EncryptedSharedPreferences.create(
                context,
                PREFS_FILE,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
            )
        }

        internal fun serializeAccounts(accounts: List<ImapAccount>): String {
            val arr = JSONArray()
            for (acc in accounts) {
                val obj = JSONObject()
                    .put("id", acc.id)
                    .put("label", acc.label)
                    .put("host", acc.host)
                    .put("port", acc.port)
                    .put("email", acc.email)
                    .put("password", acc.password)
                    .put("useSsl", acc.useSsl)
                arr.put(obj)
            }
            return arr.toString()
        }

        internal fun parseAccounts(json: String): List<ImapAccount> {
            val arr = JSONArray(json)
            val result = mutableListOf<ImapAccount>()
            for (i in 0 until arr.length()) {
                val obj = arr.getJSONObject(i)
                result.add(
                    ImapAccount(
                        id = obj.getString("id"),
                        label = obj.getString("label"),
                        host = obj.getString("host"),
                        port = obj.optInt("port", ImapAccount.DEFAULT_IMAPS_PORT),
                        email = obj.getString("email"),
                        password = obj.getString("password"),
                        useSsl = obj.optBoolean("useSsl", true),
                    )
                )
            }
            return result
        }
    }
}
