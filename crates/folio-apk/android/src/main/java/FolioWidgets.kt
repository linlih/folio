package dev.folio.apk

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.io.File

internal data class WidgetTaskItem(
    val cardId: String,
    val cardTitle: String,
    val bid: String,
    val text: String,
    val status: String,
    val priority: String?,
    val dueDate: String,
    val overdue: Boolean,
)

internal data class WidgetSnapshot(
    val todayDate: String,
    val inboxCount: Int,
    val todayTasks: List<WidgetTaskItem>,
    val todayTaskTotal: Int,
)

internal object FolioWidgetStore {
    private const val FILE_NAME = "widget_state.json"

    fun write(context: Context, json: String) {
        val tmp = File(context.filesDir, "$FILE_NAME.tmp")
        val dst = File(context.filesDir, FILE_NAME)
        tmp.writeText(json, Charsets.UTF_8)
        if (!tmp.renameTo(dst)) {
            dst.writeText(json, Charsets.UTF_8)
            tmp.delete()
        }
    }

    fun read(context: Context): WidgetSnapshot? {
        val file = File(context.filesDir, FILE_NAME)
        if (!file.exists()) return null
        return try {
            val root = JSONObject(file.readText(Charsets.UTF_8))
            val arr = root.optJSONArray("todayTasks")
            val tasks = ArrayList<WidgetTaskItem>(arr?.length() ?: 0)
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    tasks.add(
                        WidgetTaskItem(
                            cardId = o.optString("cardId", ""),
                            cardTitle = o.optString("cardTitle", ""),
                            bid = o.optString("bid", ""),
                            text = o.optString("text", ""),
                            status = o.optString("status", "todo"),
                            priority = if (o.isNull("priority")) null else o.optString("priority", ""),
                            dueDate = o.optString("dueDate", ""),
                            overdue = o.optBoolean("overdue", false),
                        )
                    )
                }
            }
            WidgetSnapshot(
                todayDate = root.optString("todayDate", ""),
                inboxCount = root.optInt("inboxCount", 0),
                todayTasks = tasks,
                todayTaskTotal = root.optInt("todayTaskTotal", tasks.size),
            )
        } catch (_: Exception) {
            null
        }
    }

    fun linkIntent(context: Context, uri: String, reqCode: Int): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).apply {
            setPackage(context.packageName)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        return PendingIntent.getActivity(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    fun shortDate(iso: String): String =
        if (iso.length >= 10) iso.substring(5, 10) else iso
}

internal object FolioWidgetHelper {
    fun refreshAll(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        val quickIds = manager.getAppWidgetIds(ComponentName(context, QuickCaptureWidgetProvider::class.java))
        if (quickIds.isNotEmpty()) {
            QuickCaptureWidgetProvider.updateWidgets(context, manager, quickIds)
        }
        val taskIds = manager.getAppWidgetIds(ComponentName(context, TodayTasksWidgetProvider::class.java))
        if (taskIds.isNotEmpty()) {
            TodayTasksWidgetProvider.updateWidgets(context, manager, taskIds)
        }
    }
}

class QuickCaptureWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        updateWidgets(context, appWidgetManager, appWidgetIds)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        updateWidgets(context, appWidgetManager, intArrayOf(appWidgetId), newOptions)
    }

    companion object {
        fun updateWidgets(
            context: Context,
            manager: AppWidgetManager,
            appWidgetIds: IntArray,
            overrideOptions: Bundle? = null,
        ) {
            val snap = FolioWidgetStore.read(context)
            val inboxCount = snap?.inboxCount ?: 0
            val badgeText = if (inboxCount > 99) "99+" else inboxCount.toString()
            val shortDate = FolioWidgetStore.shortDate(snap?.todayDate.orEmpty())

            for (id in appWidgetIds) {
                val opts = overrideOptions ?: manager.getAppWidgetOptions(id)
                val minWidth = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250)
                val compact = minWidth < 210
                val views = if (compact) {
                    RemoteViews(context.packageName, R.layout.folio_widget_quick_capture_small).apply {
                        if (inboxCount > 0) {
                            setViewVisibility(R.id.folio_small_inbox_badge, View.VISIBLE)
                            setTextViewText(R.id.folio_small_inbox_badge, badgeText)
                        } else {
                            setViewVisibility(R.id.folio_small_inbox_badge, View.GONE)
                        }
                        setOnClickPendingIntent(
                            R.id.folio_widget_quick_small_root,
                            FolioWidgetStore.linkIntent(context, "folio://capture", 101),
                        )
                    }
                } else {
                    RemoteViews(context.packageName, R.layout.folio_widget_quick_capture).apply {
                        setTextViewText(R.id.folio_widget_quick_date, shortDate)
                        if (inboxCount > 0) {
                            setViewVisibility(R.id.folio_inbox_badge, View.VISIBLE)
                            setTextViewText(R.id.folio_inbox_badge, badgeText)
                        } else {
                            setViewVisibility(R.id.folio_inbox_badge, View.GONE)
                        }
                        setOnClickPendingIntent(
                            R.id.folio_widget_quick_head,
                            FolioWidgetStore.linkIntent(context, "folio://journal/today", 100),
                        )
                        setOnClickPendingIntent(
                            R.id.folio_action_jot,
                            FolioWidgetStore.linkIntent(context, "folio://capture", 101),
                        )
                        setOnClickPendingIntent(
                            R.id.folio_action_search,
                            FolioWidgetStore.linkIntent(context, "folio://search", 102),
                        )
                        setOnClickPendingIntent(
                            R.id.folio_action_inbox,
                            FolioWidgetStore.linkIntent(context, "folio://inbox", 103),
                        )
                        setOnClickPendingIntent(
                            R.id.folio_action_paste,
                            FolioWidgetStore.linkIntent(context, "folio://inbox/paste", 104),
                        )
                    }
                }
                manager.updateAppWidget(id, views)
            }
        }
    }
}

class TodayTasksWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        updateWidgets(context, appWidgetManager, appWidgetIds)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        updateWidgets(context, appWidgetManager, intArrayOf(appWidgetId), newOptions)
    }

    companion object {
        fun updateWidgets(
            context: Context,
            manager: AppWidgetManager,
            appWidgetIds: IntArray,
            overrideOptions: Bundle? = null,
        ) {
            val snap = FolioWidgetStore.read(context)
            val tasks = snap?.todayTasks.orEmpty()
            val total = snap?.todayTaskTotal ?: 0

            for (id in appWidgetIds) {
                val opts = overrideOptions ?: manager.getAppWidgetOptions(id)
                val minHeight = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110)
                val limit = if (minHeight >= 210) 7 else 3
                val shown = tasks.take(limit)
                val remain = (total - shown.size).coerceAtLeast(0)

                val views = RemoteViews(context.packageName, R.layout.folio_widget_today_tasks)
                views.removeAllViews(R.id.folio_tasks_list)

                if (total > 0) {
                    views.setViewVisibility(R.id.folio_tasks_count, View.VISIBLE)
                    views.setTextViewText(R.id.folio_tasks_count, total.toString())
                } else {
                    views.setViewVisibility(R.id.folio_tasks_count, View.GONE)
                }

                views.setOnClickPendingIntent(
                    R.id.folio_tasks_header,
                    FolioWidgetStore.linkIntent(context, "folio://tasks", 200),
                )
                views.setOnClickPendingIntent(
                    R.id.folio_tasks_add,
                    FolioWidgetStore.linkIntent(context, "folio://capture", 201),
                )

                if (shown.isEmpty()) {
                    views.setViewVisibility(R.id.folio_tasks_list, View.GONE)
                    views.setViewVisibility(R.id.folio_tasks_empty, View.VISIBLE)
                    views.setViewVisibility(R.id.folio_tasks_more, View.GONE)
                    views.setOnClickPendingIntent(
                        R.id.folio_tasks_empty_cta,
                        FolioWidgetStore.linkIntent(context, "folio://capture", 202),
                    )
                } else {
                    views.setViewVisibility(R.id.folio_tasks_list, View.VISIBLE)
                    views.setViewVisibility(R.id.folio_tasks_empty, View.GONE)
                    for ((idx, t) in shown.withIndex()) {
                        val row = RemoteViews(context.packageName, R.layout.folio_task_row)
                        val dotRes = when {
                            t.status == "doing" -> R.drawable.folio_widget_dot_doing
                            t.priority == "urgent" || t.priority == "high" -> R.drawable.folio_widget_dot_high
                            else -> R.drawable.folio_widget_dot_todo
                        }
                        row.setImageViewResource(R.id.folio_task_dot, dotRes)
                        row.setTextViewText(R.id.folio_task_text, t.text)

                        val chipLabel = if (t.overdue) FolioWidgetStore.shortDate(t.dueDate) else t.cardTitle
                        if (chipLabel.isNotBlank()) {
                            row.setViewVisibility(R.id.folio_task_chip, View.VISIBLE)
                            row.setTextViewText(R.id.folio_task_chip, chipLabel)
                            if (t.overdue) {
                                row.setInt(R.id.folio_task_chip, "setBackgroundResource", R.drawable.folio_widget_overdue_bg)
                                row.setTextColor(R.id.folio_task_chip, context.getColor(R.color.folio_danger))
                            } else {
                                row.setInt(R.id.folio_task_chip, "setBackgroundResource", 0)
                                row.setTextColor(R.id.folio_task_chip, context.getColor(R.color.folio_muted))
                            }
                        } else {
                            row.setViewVisibility(R.id.folio_task_chip, View.GONE)
                        }

                        val uri = "folio://card/${Uri.encode(t.cardId)}?bid=${Uri.encode(t.bid)}"
                        row.setOnClickPendingIntent(
                            R.id.folio_task_row_root,
                            FolioWidgetStore.linkIntent(context, uri, 300 + idx),
                        )
                        views.addView(R.id.folio_tasks_list, row)
                    }

                    if (remain > 0) {
                        views.setViewVisibility(R.id.folio_tasks_more, View.VISIBLE)
                        views.setTextViewText(R.id.folio_tasks_more, context.getString(R.string.folio_widget_tasks_more, remain))
                        views.setOnClickPendingIntent(
                            R.id.folio_tasks_more,
                            FolioWidgetStore.linkIntent(context, "folio://tasks", 203),
                        )
                    } else {
                        views.setViewVisibility(R.id.folio_tasks_more, View.GONE)
                    }
                }
                manager.updateAppWidget(id, views)
            }
        }
    }
}
