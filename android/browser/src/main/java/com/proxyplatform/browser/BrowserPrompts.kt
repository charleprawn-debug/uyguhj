package com.proxyplatform.browser

import android.app.Activity
import android.app.AlertDialog
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.DatePicker
import android.widget.EditText
import android.widget.TimePicker
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession.PromptDelegate
import java.util.Calendar
import java.util.Locale
import java.util.UUID

private typealias Response = PromptDelegate.PromptResponse

/**
 * Native UI for page prompts. GeckoView draws none of these itself: without a
 * delegate a `<select>` list, alert, date field or file input silently does nothing.
 *
 * Every request completes its [GeckoResult] exactly once. [show] returns a
 * function that cancels the prompt (tab switched, closed or app backgrounded).
 */
internal object BrowserPrompts {
    private class Pending(private val prompt: PromptDelegate.BasePrompt) {
        val result = GeckoResult<Response>()
        var close: () -> Unit = {}
        var done = false
            private set

        fun finish(response: () -> Response) {
            if (done) return
            done = true
            result.complete(response())
        }

        fun cancel() {
            finish { prompt.dismiss() }
            close()
        }

        init {
            // The page itself can withdraw a prompt (navigation, element removed).
            prompt.setDelegate(object : PromptDelegate.PromptInstanceDelegate {
                override fun onPromptDismiss(prompt: PromptDelegate.BasePrompt) {
                    done = true
                    close()
                }
            })
        }

        fun show(dialog: AlertDialog) {
            close = { dialog.dismiss() }
            dialog.setOnDismissListener { finish { prompt.dismiss() } }
            dialog.show()
        }
    }

    fun choice(activity: Activity, prompt: PromptDelegate.ChoicePrompt, onCancel: (() -> Unit) -> Unit): GeckoResult<Response> {
        val pending = Pending(prompt)
        val rows = flatten(prompt.choices)
        val multiple = prompt.type == PromptDelegate.ChoicePrompt.Type.MULTIPLE
        val labels = rows.map { it.label as CharSequence }.toTypedArray()
        val builder = AlertDialog.Builder(activity)
        (prompt.title ?: prompt.message)?.takeIf(String::isNotBlank)?.let { builder.setTitle(it) }
        val checked = BooleanArray(rows.size) { rows[it].choice?.selected == true }
        if (multiple) {
            builder.setMultiChoiceItems(labels, checked) { dialog, index, value ->
                if (rows[index].choice == null) {
                    checked[index] = false
                    (dialog as AlertDialog).listView.setItemChecked(index, false)
                } else checked[index] = value
            }
            builder.setPositiveButton("تم") { _, _ ->
                val ids = rows.indices.filter { checked[it] }.mapNotNull { rows[it].choice?.id }.toTypedArray()
                pending.finish { prompt.confirm(ids) }
            }
            builder.setNegativeButton("إلغاء", null)
        } else {
            val selected = rows.indexOfFirst { it.choice?.selected == true }
            builder.setSingleChoiceItems(labels, selected) { dialog, index ->
                val choice = rows[index].choice ?: return@setSingleChoiceItems
                pending.finish { prompt.confirm(choice.id) }
                dialog.dismiss()
            }
        }
        val dialog = builder.create()
        onCancel(pending::cancel)
        pending.show(dialog)
        return pending.result
    }

    /** A selectable row, or a header (`choice == null`) for groups and disabled options. */
    private data class Row(val label: String, val choice: PromptDelegate.ChoicePrompt.Choice?)

    private fun flatten(choices: Array<PromptDelegate.ChoicePrompt.Choice>, indent: String = ""): List<Row> =
        choices.flatMap { choice ->
            val children = choice.items
            when {
                choice.separator -> listOf(Row("──────────", null))
                children != null -> listOf(Row(indent + choice.label, null)) + flatten(children, "$indent    ")
                choice.disabled -> listOf(Row("$indent${choice.label} (غير متاح)", null))
                else -> listOf(Row(indent + choice.label, choice))
            }
        }

    fun alert(activity: Activity, prompt: PromptDelegate.AlertPrompt, onCancel: (() -> Unit) -> Unit): GeckoResult<Response> {
        val pending = Pending(prompt)
        onCancel(pending::cancel)
        pending.show(
            AlertDialog.Builder(activity).setTitle(prompt.title).setMessage(prompt.message)
                .setPositiveButton("حسنًا", null).create(),
        )
        return pending.result
    }

    fun confirm(activity: Activity, prompt: PromptDelegate.ButtonPrompt, onCancel: (() -> Unit) -> Unit): GeckoResult<Response> {
        val pending = Pending(prompt)
        onCancel(pending::cancel)
        pending.show(
            AlertDialog.Builder(activity).setTitle(prompt.title).setMessage(prompt.message)
                .setPositiveButton("موافق") { _, _ ->
                    pending.finish { prompt.confirm(PromptDelegate.ButtonPrompt.Type.POSITIVE) }
                }
                .setNegativeButton("إلغاء") { _, _ ->
                    pending.finish { prompt.confirm(PromptDelegate.ButtonPrompt.Type.NEGATIVE) }
                }
                .create(),
        )
        return pending.result
    }

    fun text(activity: Activity, prompt: PromptDelegate.TextPrompt, onCancel: (() -> Unit) -> Unit): GeckoResult<Response> {
        val pending = Pending(prompt)
        val input = EditText(activity).apply { setText(prompt.defaultValue.orEmpty()) }
        onCancel(pending::cancel)
        pending.show(
            AlertDialog.Builder(activity).setTitle(prompt.title).setMessage(prompt.message).setView(input)
                .setPositiveButton("موافق") { _, _ -> pending.finish { prompt.confirm(input.text.toString()) } }
                .setNegativeButton("إلغاء", null)
                .create(),
        )
        return pending.result
    }

    /** Date, month, time and datetime-local fields. Week fields use a text box. */
    fun dateTime(activity: Activity, prompt: PromptDelegate.DateTimePrompt, onCancel: (() -> Unit) -> Unit): GeckoResult<Response> {
        val pending = Pending(prompt)
        val type = prompt.type
        val initial = prompt.defaultValue.orEmpty()
        val now = Calendar.getInstance()
        val date = Regex("(\\d{4})-(\\d{2})(?:-(\\d{2}))?").find(initial)
        val time = Regex("(\\d{2}):(\\d{2})").find(initial)
        val title = prompt.title?.takeIf(String::isNotBlank)
        val datePicker = if (type == PromptDelegate.DateTimePrompt.Type.DATE ||
            type == PromptDelegate.DateTimePrompt.Type.MONTH ||
            type == PromptDelegate.DateTimePrompt.Type.DATETIME_LOCAL
        ) DatePicker(activity).apply {
            init(
                date?.groupValues?.get(1)?.toInt() ?: now.get(Calendar.YEAR),
                date?.groupValues?.get(2)?.toInt()?.minus(1) ?: now.get(Calendar.MONTH),
                date?.groupValues?.get(3)?.toIntOrNull() ?: now.get(Calendar.DAY_OF_MONTH),
                null,
            )
        } else null
        val timePicker = if (type == PromptDelegate.DateTimePrompt.Type.TIME ||
            type == PromptDelegate.DateTimePrompt.Type.DATETIME_LOCAL
        ) TimePicker(activity).apply {
            setIs24HourView(true)
            hour = time?.groupValues?.get(1)?.toInt() ?: now.get(Calendar.HOUR_OF_DAY)
            minute = time?.groupValues?.get(2)?.toInt() ?: now.get(Calendar.MINUTE)
        } else null
        val textInput = if (datePicker == null && timePicker == null) {
            EditText(activity).apply { setText(initial); hint = "2026-W01" }
        } else null
        val content = android.widget.LinearLayout(activity).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            listOfNotNull<android.view.View>(datePicker, timePicker, textInput).forEach { addView(it) }
        }
        fun value(): String {
            textInput?.let { return it.text.toString() }
            val day = datePicker?.let {
                val month = String.format(Locale.US, "%04d-%02d", it.year, it.month + 1)
                if (type == PromptDelegate.DateTimePrompt.Type.MONTH) month
                else month + String.format(Locale.US, "-%02d", it.dayOfMonth)
            }
            val clock = timePicker?.let { String.format(Locale.US, "%02d:%02d", it.hour, it.minute) }
            return listOfNotNull(day, clock).joinToString("T")
        }
        onCancel(pending::cancel)
        pending.show(
            AlertDialog.Builder(activity).setTitle(title)
                .setView(android.widget.ScrollView(activity).apply { addView(content) })
                .setPositiveButton("موافق") { _, _ ->
                    datePicker?.clearFocus()
                    timePicker?.clearFocus()
                    pending.finish { prompt.confirm(value()) }
                }
                .setNegativeButton("إلغاء", null)
                .create(),
        )
        return pending.result
    }

    fun color(activity: Activity, prompt: PromptDelegate.ColorPrompt, onCancel: (() -> Unit) -> Unit): GeckoResult<Response> {
        val pending = Pending(prompt)
        val input = EditText(activity).apply { setText(prompt.defaultValue ?: "#000000") }
        onCancel(pending::cancel)
        pending.show(
            AlertDialog.Builder(activity).setTitle(prompt.title?.takeIf(String::isNotBlank) ?: "رمز اللون")
                .setView(input)
                .setPositiveButton("موافق") { _, _ ->
                    val value = input.text.toString().trim().lowercase(Locale.US)
                    pending.finish {
                        if (Regex("#[0-9a-f]{6}").matches(value)) prompt.confirm(value) else prompt.dismiss()
                    }
                }
                .setNegativeButton("إلغاء", null)
                .create(),
        )
        return pending.result
    }

    /** Opens the system document picker; the page only receives what the user picks. */
    fun file(activity: ComponentActivity, prompt: PromptDelegate.FilePrompt): GeckoResult<Response> {
        val pending = Pending(prompt)
        val multiple = prompt.type == PromptDelegate.FilePrompt.Type.MULTIPLE
        val types = prompt.mimeTypes.orEmpty().filter { '/' in it }.toTypedArray()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.singleOrNull() ?: "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        if (types.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types)
        var launcher: ActivityResultLauncher<Intent>? = null
        launcher = activity.activityResultRegistry.register(
            "page-file-${UUID.randomUUID()}",
            ActivityResultContracts.StartActivityForResult(),
        ) { result ->
            launcher?.unregister()
            val data = result.data.takeIf { result.resultCode == Activity.RESULT_OK }
            val clip = data?.clipData
            val uris: List<Uri> = if (clip != null) (0 until clip.itemCount).map { clip.getItemAt(it).uri }
            else listOfNotNull(data?.data)
            pending.finish { answer(activity, prompt, multiple, uris) }
        }
        runCatching { launcher?.launch(intent) }.onFailure { pending.cancel() }
        return pending.result
    }

    private fun answer(
        context: Context,
        prompt: PromptDelegate.FilePrompt,
        multiple: Boolean,
        uris: List<Uri>,
    ): Response = runCatching {
        when {
            uris.isEmpty() -> prompt.dismiss()
            multiple -> prompt.confirm(context, uris.toTypedArray())
            else -> prompt.confirm(context, uris.first())
        }
    }.getOrElse { prompt.dismiss() }
}
