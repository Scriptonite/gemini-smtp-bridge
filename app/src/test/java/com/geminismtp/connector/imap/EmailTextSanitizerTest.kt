package com.geminismtp.connector.imap

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EmailTextSanitizerTest {

    @Test
    fun stripsHtmlStyleAndScriptBlocks() {
        val html = """
            <html>
              <head><style>body { color: red; }</style></head>
              <body>
                <script>alert('x')</script>
                <p>Hello &amp; welcome!</p>
                <div>Invoice #42 is due.</div>
              </body>
            </html>
        """.trimIndent()

        val cleaned = EmailTextSanitizer.stripHtml(html)
        assertEquals("Hello & welcome! Invoice #42 is due.", cleaned)
    }

    @Test
    fun truncatesLongSnippetsWithEllipsis() {
        val text = "a".repeat(500)
        val snippet = EmailTextSanitizer.toSnippet(text, 100)
        assertEquals(100, snippet.length)
        assertTrue(snippet.endsWith("…"))
    }
}
