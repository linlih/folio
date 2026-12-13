import SwiftUI
import WidgetKit

private let appGroupId = "group.dev.folio.app"

struct WidgetTaskEntry: Codable, Identifiable {
    let cardId: String
    let cardTitle: String
    let isJournal: Bool
    let bid: String
    let text: String
    let status: String
    let priority: String?
    let dueDate: String
    let isDeadline: Bool
    let overdue: Bool

    var id: String { "\(cardId):\(bid)" }
}

struct WidgetSnapshotData: Codable {
    let version: Int
    let generatedAt: Int64
    let todayDate: String
    let inboxCount: Int
    let todayTasks: [WidgetTaskEntry]
    let todayTaskTotal: Int
}

struct FolioEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshotData?
}

struct FolioTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> FolioEntry {
        FolioEntry(
            date: Date(),
            snapshot: WidgetSnapshotData(
                version: 1,
                generatedAt: 0,
                todayDate: "",
                inboxCount: 3,
                todayTasks: [
                    WidgetTaskEntry(
                        cardId: "sample",
                        cardTitle: "Notes",
                        isJournal: false,
                        bid: "b1",
                        text: isZh ? "整理本周阅读笔记与卡片" : "Review weekly reading notes",
                        status: "doing",
                        priority: "high",
                        dueDate: "",
                        isDeadline: true,
                        overdue: false
                    )
                ],
                todayTaskTotal: 1
            )
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (FolioEntry) -> Void) {
        completion(FolioEntry(date: Date(), snapshot: loadSnapshot()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<FolioEntry>) -> Void) {
        let entry = FolioEntry(date: Date(), snapshot: loadSnapshot())
        let next = Calendar.current.date(byAdding: .minute, value: 30, to: Date()) ?? Date().addingTimeInterval(1800)
        completion(Timeline(entries: [entry], policy: .after(next)))
    }

    private func loadSnapshot() -> WidgetSnapshotData? {
        guard let box = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else {
            return nil
        }
        let url = box.appendingPathComponent("widget_state.json")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshotData.self, from: data)
    }
}

private var isZh: Bool {
    Locale.preferredLanguages.first?.hasPrefix("zh") == true
}

private func l(_ zh: String, _ en: String) -> String {
    isZh ? zh : en
}

private func shortDate(_ iso: String) -> String {
    iso.count >= 10 ? String(iso.dropFirst(5).prefix(5)) : iso
}

private func deepUrl(_ str: String) -> URL {
    URL(string: str) ?? URL(string: "folio://capture")!
}

private func taskUrl(_ task: WidgetTaskEntry) -> URL {
    let cid = task.cardId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? task.cardId
    let bid = task.bid.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? task.bid
    return deepUrl("folio://card/\(cid)?bid=\(bid)")
}

private enum FolioPalette {
    static func paper(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.110, green: 0.102, blue: 0.090) : Color(red: 0.992, green: 0.980, blue: 0.965)
    }
    static func surface(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.149, green: 0.137, blue: 0.122) : Color(red: 0.953, green: 0.937, blue: 0.910)
    }
    static func ink(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.957, green: 0.941, blue: 0.918) : Color(red: 0.216, green: 0.208, blue: 0.184)
    }
    static func secondary(_ scheme: ColorScheme) -> Color {
        ink(scheme).opacity(0.72)
    }
    static func muted(_ scheme: ColorScheme) -> Color {
        ink(scheme).opacity(0.52)
    }
    static func border(_ scheme: ColorScheme) -> Color {
        ink(scheme).opacity(0.11)
    }
    static func accent(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.549, green: 0.706, blue: 0.871) : Color(red: 0.184, green: 0.365, blue: 0.541)
    }
    static func danger(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.894, green: 0.494, blue: 0.447) : Color(red: 0.710, green: 0.322, blue: 0.247)
    }
    static let doing = Color(red: 0.788, green: 0.576, blue: 0.039)
}

private extension View {
    func folioWidgetBackground(_ color: Color) -> some View {
        Group {
            if #available(iOSApplicationExtension 17.0, *) {
                self.containerBackground(for: .widget) { color }
            } else {
                self.background(color)
            }
        }
    }
}

struct QuickCaptureWidgetView: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetFamily) private var family
    let entry: FolioEntry

    var body: some View {
        let inboxCount = entry.snapshot?.inboxCount ?? 0
        if #available(iOSApplicationExtension 16.0, *), family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 20, weight: .medium))
            }
            .widgetURL(deepUrl("folio://capture"))
        } else if family == .systemSmall {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(l("页 · Folio", "Folio"))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(FolioPalette.muted(scheme))
                    Spacer()
                    if inboxCount > 0 {
                        Text(inboxCount > 99 ? "99+" : "\(inboxCount)")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(FolioPalette.paper(scheme))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(FolioPalette.accent(scheme))
                            .clipShape(Capsule())
                    }
                }
                Spacer()
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(FolioPalette.accent(scheme).opacity(0.13))
                        .frame(width: 34, height: 34)
                    Image(systemName: "square.and.pencil")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(FolioPalette.accent(scheme))
                }
                .padding(.bottom, 8)
                Text(l("记一笔", "Quick Note"))
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(FolioPalette.ink(scheme))
                Text(l("写进今日日记", "Add to journal"))
                    .font(.system(size: 11.5))
                    .foregroundColor(FolioPalette.muted(scheme))
                    .lineLimit(1)
            }
            .padding(14)
            .folioWidgetBackground(FolioPalette.paper(scheme))
            .widgetURL(deepUrl("folio://capture"))
        } else {
            VStack(spacing: 10) {
                HStack {
                    Link(destination: deepUrl("folio://journal/today")) {
                        Text(l("页 · 快速开始", "Folio · Quick Start"))
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundColor(FolioPalette.secondary(scheme))
                    }
                    Spacer()
                    if let today = entry.snapshot?.todayDate, !today.isEmpty {
                        Text(shortDate(today))
                            .font(.system(size: 11))
                            .foregroundColor(FolioPalette.muted(scheme))
                    }
                }
                HStack(spacing: 8) {
                    QuickTile(
                        title: l("记想法", "Jot"),
                        systemImage: "square.and.pencil",
                        url: deepUrl("folio://capture"),
                        primary: true,
                        badge: 0
                    )
                    QuickTile(
                        title: l("搜卡片", "Search"),
                        systemImage: "magnifyingglass",
                        url: deepUrl("folio://search"),
                        primary: false,
                        badge: 0
                    )
                    QuickTile(
                        title: l("收集箱", "Inbox"),
                        systemImage: "tray",
                        url: deepUrl("folio://inbox"),
                        primary: false,
                        badge: inboxCount
                    )
                    QuickTile(
                        title: l("存剪贴板", "Paste"),
                        systemImage: "doc.on.clipboard",
                        url: deepUrl("folio://inbox/paste"),
                        primary: false,
                        badge: 0
                    )
                }
            }
            .padding(14)
            .folioWidgetBackground(FolioPalette.paper(scheme))
        }
    }
}

private struct QuickTile: View {
    @Environment(\.colorScheme) private var scheme
    let title: String
    let systemImage: String
    let url: URL
    let primary: Bool
    let badge: Int

    var body: some View {
        Link(destination: url) {
            ZStack(alignment: .topTrailing) {
                VStack(spacing: 6) {
                    Image(systemName: systemImage)
                        .font(.system(size: 17, weight: .medium))
                        .foregroundColor(primary ? FolioPalette.accent(scheme) : FolioPalette.ink(scheme))
                    Text(title)
                        .font(.system(size: 11, weight: primary ? .semibold : .regular))
                        .foregroundColor(primary ? FolioPalette.accent(scheme) : FolioPalette.ink(scheme))
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .fill(primary ? FolioPalette.accent(scheme).opacity(0.13) : FolioPalette.surface(scheme))
                )
                if badge > 0 {
                    Text(badge > 99 ? "99+" : "\(badge)")
                        .font(.system(size: 9.5, weight: .bold))
                        .foregroundColor(FolioPalette.paper(scheme))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1.5)
                        .background(FolioPalette.accent(scheme))
                        .clipShape(Capsule())
                        .padding(4)
                }
            }
        }
    }
}

struct TodayTasksWidgetView: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetFamily) private var family
    let entry: FolioEntry

    var body: some View {
        let tasks = entry.snapshot?.todayTasks ?? []
        let total = entry.snapshot?.todayTaskTotal ?? 0
        if #available(iOSApplicationExtension 16.0, *), family == .accessoryRectangular {
            VStack(alignment: .leading, spacing: 2) {
                Text(l("今日任务 · \(total)", "Today · \(total)"))
                    .font(.system(size: 12, weight: .semibold))
                if let first = tasks.first {
                    Text(first.text)
                        .font(.system(size: 12))
                        .lineLimit(2)
                } else {
                    Text(l("今天没有待办", "No tasks due today"))
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .widgetURL(tasks.first.map(taskUrl) ?? deepUrl("folio://tasks"))
        } else {
            let maxRows = family == .systemLarge ? 7 : 3
            let shown = Array(tasks.prefix(maxRows))
            let remain = max(0, total - shown.count)

            VStack(alignment: .leading, spacing: 7) {
                HStack {
                    Link(destination: deepUrl("folio://tasks")) {
                        HStack(spacing: 6) {
                            Text(l("今日任务", "Today"))
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundColor(FolioPalette.secondary(scheme))
                            if total > 0 {
                                Text("\(total)")
                                    .font(.system(size: 11, weight: .bold))
                                    .foregroundColor(FolioPalette.accent(scheme))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1.5)
                                    .background(FolioPalette.accent(scheme).opacity(0.13))
                                    .clipShape(Capsule())
                            }
                        }
                    }
                    Spacer()
                    Link(destination: deepUrl("folio://capture")) {
                        Image(systemName: "plus")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(FolioPalette.ink(scheme))
                            .frame(width: 24, height: 24)
                            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(FolioPalette.surface(scheme)))
                    }
                }

                if shown.isEmpty {
                    Spacer()
                    VStack(spacing: 8) {
                        Text(l("今天没有待办", "No tasks due today"))
                            .font(.system(size: 12.5))
                            .foregroundColor(FolioPalette.muted(scheme))
                        Link(destination: deepUrl("folio://capture")) {
                            Text(l("+ 记一条想法或任务", "+ Jot a note or task"))
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundColor(FolioPalette.accent(scheme))
                                .padding(.horizontal, 12)
                                .padding(.vertical, 5)
                                .background(Capsule().fill(FolioPalette.accent(scheme).opacity(0.13)))
                        }
                    }
                    .frame(maxWidth: .infinity)
                    Spacer()
                } else {
                    VStack(spacing: 5) {
                        ForEach(shown) { t in
                            Link(destination: taskUrl(t)) {
                                HStack(spacing: 8) {
                                    TaskStatusDot(status: t.status, priority: t.priority, scheme: scheme)
                                    Text(t.text)
                                        .font(.system(size: 13))
                                        .foregroundColor(FolioPalette.ink(scheme))
                                        .lineLimit(1)
                                    Spacer(minLength: 4)
                                    let chip = t.overdue ? shortDate(t.dueDate) : t.cardTitle
                                    if !chip.isEmpty {
                                        Text(chip)
                                            .font(.system(size: 10.5, weight: t.overdue ? .semibold : .regular))
                                            .foregroundColor(t.overdue ? FolioPalette.danger(scheme) : FolioPalette.muted(scheme))
                                            .lineLimit(1)
                                            .padding(.horizontal, t.overdue ? 6 : 0)
                                            .padding(.vertical, t.overdue ? 1.5 : 0)
                                            .background(t.overdue ? FolioPalette.danger(scheme).opacity(0.13) : Color.clear)
                                            .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                                    }
                                }
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6)
                                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(FolioPalette.surface(scheme)))
                            }
                        }
                    }
                    Spacer(minLength: 0)
                    if remain > 0 {
                        HStack {
                            Spacer()
                            Link(destination: deepUrl("folio://tasks")) {
                                Text(l("还有 \(remain) 项", "+\(remain) more"))
                                    .font(.system(size: 11))
                                    .foregroundColor(FolioPalette.muted(scheme))
                            }
                        }
                    }
                }
            }
            .padding(14)
            .folioWidgetBackground(FolioPalette.paper(scheme))
        }
    }
}

private struct TaskStatusDot: View {
    let status: String
    let priority: String?
    let scheme: ColorScheme

    var body: some View {
        if status == "doing" {
            Circle()
                .fill(FolioPalette.doing)
                .frame(width: 10, height: 10)
        } else {
            let stroke = (priority == "urgent" || priority == "high") ? FolioPalette.danger(scheme) : FolioPalette.muted(scheme)
            Circle()
                .strokeBorder(stroke, lineWidth: 1.6)
                .frame(width: 11, height: 11)
        }
    }
}

struct FolioQuickCaptureWidget: Widget {
    let kind = "FolioQuickCaptureWidget"

    private var families: [WidgetFamily] {
        if #available(iOSApplicationExtension 16.0, *) {
            return [.systemSmall, .systemMedium, .accessoryCircular]
        }
        return [.systemSmall, .systemMedium]
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: FolioTimelineProvider()) { entry in
            QuickCaptureWidgetView(entry: entry)
        }
        .configurationDisplayName(l("速记与快捷入口", "Quick Capture"))
        .description(l("一秒记想法到今日日记、搜索卡片或查看收集箱。", "Jot to today's journal, search cards, or open inbox."))
        .supportedFamilies(families)
    }
}

struct FolioTodayTasksWidget: Widget {
    let kind = "FolioTodayTasksWidget"

    private var families: [WidgetFamily] {
        if #available(iOSApplicationExtension 16.0, *) {
            return [.systemMedium, .systemLarge, .accessoryRectangular]
        }
        return [.systemMedium, .systemLarge]
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: FolioTimelineProvider()) { entry in
            TodayTasksWidgetView(entry: entry)
        }
        .configurationDisplayName(l("今日任务", "Today's Tasks"))
        .description(l("查看今天待办与已逾期任务，点击直达原卡片。", "View overdue and due-today tasks from your notes."))
        .supportedFamilies(families)
    }
}

@main
struct FolioWidgets: WidgetBundle {
    var body: some Widget {
        FolioQuickCaptureWidget()
        FolioTodayTasksWidget()
    }
}
