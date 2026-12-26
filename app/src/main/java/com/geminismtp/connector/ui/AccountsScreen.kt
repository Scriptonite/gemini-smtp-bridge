package com.geminismtp.connector.ui

import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.NetworkCheck
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.geminismtp.connector.data.AccountRepository
import com.geminismtp.connector.data.AccountValidator
import com.geminismtp.connector.data.ImapAccount
import com.geminismtp.connector.imap.ImapEmailClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountsScreen(
    accountRepo: AccountRepository,
    imapClient: ImapEmailClient,
) {
    var accounts by remember { mutableStateOf(accountRepo.getAll()) }
    var editingAccount by remember { mutableStateOf<ImapAccount?>(null) }
    var showAccountDialog by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<ImapAccount?>(null) }
    var testingAccountId by remember { mutableStateOf<String?>(null) }

    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    val canAddMore = accounts.size < ImapAccount.MAX_ACCOUNTS

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Gemini SMTP Mail Connector")
                        Text(
                            text = "${accounts.size} / ${ImapAccount.MAX_ACCOUNTS} accounts configured",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        floatingActionButton = {
            if (canAddMore) {
                FloatingActionButton(
                    onClick = {
                        editingAccount = null
                        showAccountDialog = true
                    },
                ) {
                    Icon(Icons.Default.Add, contentDescription = "Add email account")
                }
            }
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(horizontal = 16.dp),
        ) {
            ConnectorStatusCard()

            Spacer(modifier = Modifier.height(12.dp))

            if (accounts.isEmpty()) {
                EmptyAccountsCard()
            } else {
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(accounts, key = { it.id }) { account ->
                        AccountItemCard(
                            account = account,
                            isTesting = testingAccountId == account.id,
                            onTest = {
                                testingAccountId = account.id
                                scope.launch {
                                    val result = withContext(Dispatchers.IO) {
                                        imapClient.testConnection(account)
                                    }
                                    testingAccountId = null
                                    val msg = result.fold(
                                        onSuccess = { unread ->
                                            "${account.label}: Connected ($unread unread)"
                                        },
                                        onFailure = { err ->
                                            "${account.label}: Failed (${err.message ?: err.javaClass.simpleName})"
                                        },
                                    )
                                    snackbarHostState.showSnackbar(msg)
                                }
                            },
                            onEdit = {
                                editingAccount = account
                                showAccountDialog = true
                            },
                            onDelete = {
                                pendingDelete = account
                            },
                        )
                    }
                    item { Spacer(modifier = Modifier.height(80.dp)) }
                }
            }
        }
    }

    if (showAccountDialog) {
        AccountEditorDialog(
            initial = editingAccount,
            existingAccounts = accounts,
            onDismiss = { showAccountDialog = false },
            onSave = { account ->
                accounts = accountRepo.upsert(account)
                showAccountDialog = false
                scope.launch {
                    snackbarHostState.showSnackbar("Saved account \"${account.label}\".")
                }
            },
        )
    }

    pendingDelete?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("Remove account?") },
            text = {
                Text("Remove \"${target.label}\" (${target.email}) from Gemini SMTP Mail Connector?")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        accounts = accountRepo.delete(target.id)
                        pendingDelete = null
                        scope.launch {
                            snackbarHostState.showSnackbar("Removed \"${target.label}\".")
                        }
                    },
                ) {
                    Text("Remove")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) {
                    Text("Cancel")
                }
            },
        )
    }
}

@Composable
private fun ConnectorStatusCard() {
    val apiSupported = Build.VERSION.SDK_INT >= 36
    Card(
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer,
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Text(
                text = "Headless Gemini Connector (Read-Only + Mark Read)",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = "This app stores up to 10 IMAP accounts encrypted on-device for Gemini to read and summarize. Emails are never loaded or displayed inside this app.",
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = if (apiSupported) {
                    "AppFunctions status: Active (Android ${Build.VERSION.RELEASE}, API ${Build.VERSION.SDK_INT})"
                } else {
                    "AppFunctions status: Requires Android 16+ (API 36). Current device is API ${Build.VERSION.SDK_INT}; you can still configure and test accounts here."
                },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
            )
        }
    }
}

@Composable
private fun EmptyAccountsCard() {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant,
        ),
    ) {
        Column(modifier = Modifier.padding(20.dp)) {
            Text(
                text = "No email accounts configured yet",
                style = MaterialTheme.typography.titleMedium,
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = "Tap + to add your first cPanel / IMAP account (port 993 SSL/TLS). Give each account a short label like \"Work\" or \"Support\" so Gemini can target it by name.",
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun AccountItemCard(
    account: ImapAccount,
    isTesting: Boolean,
    onTest: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = account.label,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = account.email,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    text = "${account.host}:${account.port} (${if (account.useSsl) "IMAPS SSL/TLS" else "IMAP STARTTLS"})",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (isTesting) {
                CircularProgressIndicator(
                    modifier = Modifier
                        .padding(horizontal = 12.dp)
                        .size(20.dp),
                    strokeWidth = 2.dp,
                )
            } else {
                IconButton(onClick = onTest) {
                    Icon(
                        imageVector = Icons.Default.NetworkCheck,
                        contentDescription = "Test IMAP connection",
                    )
                }
            }

            IconButton(onClick = onEdit) {
                Icon(
                    imageVector = Icons.Default.Edit,
                    contentDescription = "Edit account",
                )
            }

            IconButton(onClick = onDelete) {
                Icon(
                    imageVector = Icons.Default.Delete,
                    contentDescription = "Delete account",
                )
            }
        }
    }
}

@Composable
private fun AccountEditorDialog(
    initial: ImapAccount?,
    existingAccounts: List<ImapAccount>,
    onDismiss: () -> Unit,
    onSave: (ImapAccount) -> Unit,
) {
    var label by remember { mutableStateOf(initial?.label.orEmpty()) }
    var host by remember { mutableStateOf(initial?.host.orEmpty()) }
    var portText by remember { mutableStateOf((initial?.port ?: ImapAccount.DEFAULT_IMAPS_PORT).toString()) }
    var email by remember { mutableStateOf(initial?.email.orEmpty()) }
    var password by remember { mutableStateOf(initial?.password.orEmpty()) }
    var useSsl by remember { mutableStateOf(initial?.useSsl ?: true) }
    var showPassword by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "Add Email Account" else "Edit Email Account") },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = label,
                    onValueChange = { label = it; errorMessage = null },
                    label = { Text("Label (e.g. Work, Support)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = host,
                    onValueChange = { host = it; errorMessage = null },
                    label = { Text("IMAP Host (e.g. mail.yourdomain.com)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    OutlinedTextField(
                        value = portText,
                        onValueChange = { portText = it.filter(Char::isDigit); errorMessage = null },
                        label = { Text("Port") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("SSL/TLS", style = MaterialTheme.typography.labelMedium)
                        Switch(
                            checked = useSsl,
                            onCheckedChange = { checked ->
                                useSsl = checked
                                if (checked && portText == "143") portText = "993"
                                if (!checked && portText == "993") portText = "143"
                            },
                        )
                    }
                }
                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it; errorMessage = null },
                    label = { Text("Email Address / Username") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it; errorMessage = null },
                    label = { Text("Password / App Password") },
                    singleLine = true,
                    visualTransformation = if (showPassword) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    trailingIcon = {
                        IconButton(onClick = { showPassword = !showPassword }) {
                            Icon(
                                imageVector = if (showPassword) {
                                    Icons.Default.VisibilityOff
                                } else {
                                    Icons.Default.Visibility
                                },
                                contentDescription = if (showPassword) "Hide password" else "Show password",
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )

                errorMessage?.let { err ->
                    Text(
                        text = err,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val candidate = ImapAccount(
                        id = initial?.id ?: UUID.randomUUID().toString(),
                        label = label.trim(),
                        host = host.trim(),
                        port = portText.toIntOrNull() ?: -1,
                        email = email.trim(),
                        password = password,
                        useSsl = useSsl,
                    )
                    val validationError = AccountValidator.validate(candidate, existingAccounts)
                    if (validationError != null) {
                        errorMessage = validationError
                    } else {
                        onSave(candidate)
                    }
                },
            ) {
                Text("Save")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}
