package com.geminismtp.connector.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import com.geminismtp.connector.data.AccountRepository
import com.geminismtp.connector.imap.ImapEmailClient

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val accountRepo = AccountRepository(applicationContext)
        val imapClient = ImapEmailClient()

        setContent {
            MaterialTheme {
                Surface(color = MaterialTheme.colorScheme.background) {
                    AccountsScreen(
                        accountRepo = accountRepo,
                        imapClient = imapClient,
                    )
                }
            }
        }
    }
}
