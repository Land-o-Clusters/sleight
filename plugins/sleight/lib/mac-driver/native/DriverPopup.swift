import Foundation
import ApplicationServices

enum DriverSafariPopupActionCensus: Int {
    case unsampled = 0, cancelOnly, empty, cancelAndOther, other, unsupported, unreadable, malformed, webPlaceholder

    // The empty owner child in the recorded Safari Country and survey reads
    // advertises these four actions. Preserve the existing wire census.
    private static let webPlaceholderNames: Set<String> = ["AXPress", "AXShowMenu", "AXScrollToVisible", kAXCancelAction]
    private static let webPlaceholderSecondary = [
        "cancel": kAXCancelAction, "show menu": "AXShowMenu", "AXScrollToVisible": "AXScrollToVisible",
    ]

    var diagnosticCode: Int { self == .webPlaceholder ? Self.cancelAndOther.rawValue : rawValue }

    static func allowsPlaceholder(_ menu: DriverElement) -> Bool {
        if menu.popupRawActions == .webPlaceholder { return menu.secondary == webPlaceholderSecondary }
        return menu.secondary == ["cancel": kAXCancelAction]
    }

    static func matchesPlaceholder(_ names: [String], census: Self?) -> Bool {
        classify(names) == (census == .webPlaceholder ? .webPlaceholder : .cancelOnly)
    }

    static func classify(_ names: [String]) -> Self {
        if names == [kAXCancelAction] { return .cancelOnly }
        if names.isEmpty { return .empty }
        if names.count == webPlaceholderNames.count, Set(names) == webPlaceholderNames { return .webPlaceholder }
        return names.contains(kAXCancelAction) ? .cancelAndOther : .other
    }

    static func classify(status: AXError, values: CFArray?) -> Self {
        if status == .attributeUnsupported { return .unsupported }
        guard status == .success else { return .unreadable }
        guard let names = values as? [String] else { return .malformed }
        return classify(names)
    }

    static func projected(_ secondary: [String: String]) -> Self {
        if secondary == ["cancel": kAXCancelAction] { return .cancelOnly }
        if secondary.isEmpty { return .empty }
        return secondary["cancel"] == kAXCancelAction ? .cancelAndOther : .other
    }
}
