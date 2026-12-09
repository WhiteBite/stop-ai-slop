package whitebite.slop

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class StopAiSlopLocalePathTest {
    @Test
    fun `i18n directory paths are locale`() {
        assertTrue(isLocalePath("app/locales/fa-IR.kt"))
        assertTrue(isLocalePath("app/i18n/strings.kt"))
        assertTrue(isLocalePath("res/translations/messages.kt"))
    }

    @Test
    fun `lang tagged names with region subtag are locale`() {
        assertTrue(isLocalePath("messages.fa-IR.json"))
        assertTrue(isLocalePath("src/messages.en-US.kt"))
    }

    @Test
    fun `plain source paths are not locale`() {
        assertFalse(isLocalePath("src/main.kt"))
        assertFalse(isLocalePath("res/values-fa/strings.kt"))
    }

    @Test
    fun `windows separators normalize before matching`() {
        assertTrue(isLocalePath("app\\locales\\fa-IR.kt"))
    }
}
