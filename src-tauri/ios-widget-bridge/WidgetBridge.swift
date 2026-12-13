import WidgetKit

/// Called from Rust (`write_ios_widget_snapshot` via `dlsym`) when `widget_state.json`
/// changes so WidgetKit reloads timelines immediately.
@_cdecl("folio_reload_widgets")
public func folio_reload_widgets() {
    if #available(iOS 14.0, *) {
        WidgetCenter.shared.reloadAllTimelines()
    }
}
