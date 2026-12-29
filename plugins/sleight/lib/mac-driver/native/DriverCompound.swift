import Foundation

// Swift String == uses canonical equivalence. Compound selectors compare the
// original UTF-16 code units instead, without display cleanup or normalization.
enum DriverCompoundRaw {
    static func equal(_ lhs: String, _ rhs: String) -> Bool {
        lhs.utf16.elementsEqual(rhs.utf16)
    }
}

struct DriverCompoundSelector {
    let role: String
    let source: String
    let label: String
}

struct DriverCompoundRawNode {
    let token: String
    let parent: String
    let role: String
    let title: String?
    let description: String?
    var help: String? = nil
    var value: String? = nil
    let active: Bool
    let enabled: Bool
    let secure: Bool
    var childrenComplete: Bool = true
    var actions: [String] = []
}

enum DriverCompoundStop: String, Error {
    case incomplete = "OBSERVATION_INCOMPLETE"
    case ambiguous = "AMBIGUOUS_STEP"
    case missing = "STEP_NOT_FOUND"
    case disabled = "STEP_DISABLED"
    case secure = "SECURE_FIELD"
    case foreground = "BACKGROUND_UNAVAILABLE"
}

enum DriverCompoundResolver {
    // AXMenuBar -> AXMenuBarItem -> AXMenu -> AXMenuItem, repeated for each
    // submenu. Dormant children count, including disabled twins. nil is absence
    // only, not permission to probe by pressing a parent after another failure.
    static func unopened(_ selectors: [DriverCompoundSelector], bar: String,
                         ownerProved: Bool, nodes: [DriverCompoundRawNode], allowSubmenu: Bool = false, allowTitle: Bool = false) throws -> [DriverCompoundRawNode]? {
        guard ownerProved, nodes.allSatisfy({ $0.childrenComplete }) else { throw DriverCompoundStop.incomplete }
        guard let root = nodes.first(where: { DriverCompoundRaw.equal($0.token, bar) }),
              root.role == "AXMenuBar", root.active, !root.secure else { throw DriverCompoundStop.incomplete }
        guard !nodes.contains(where: { $0.role == "AXMenu" && $0.active }) else { throw DriverCompoundStop.foreground }
        var container = bar, path: [DriverCompoundRawNode] = []
        for (index, selector) in selectors.enumerated() {
            guard ["title", "description"].contains(selector.source) else { throw DriverCompoundStop.incomplete }
            let children = nodes.filter { DriverCompoundRaw.equal($0.parent, container) }
            let named = children.filter { node in
                let label = selector.source == "title" ? node.title : node.description
                return label.map { DriverCompoundRaw.equal($0, selector.label) } == true
            }
            let matches = named.filter { DriverCompoundRaw.equal($0.role, selector.role) }
            guard matches.count < 2 else { throw DriverCompoundStop.ambiguous }
            guard let node = matches.first else {
                guard named.isEmpty else { throw DriverCompoundStop.incomplete }
                return nil
            }
            guard !node.secure else { throw DriverCompoundStop.secure }
            path.append(node)
            let submenus = nodes.filter { DriverCompoundRaw.equal($0.parent, node.token) }
            if index == selectors.count - 1 {
                guard (node.role == "AXMenuItem" || allowTitle && node.role == "AXMenuBarItem"),
                      submenus.isEmpty || (allowSubmenu || allowTitle) && submenus.count == 1 && submenus[0].role == "AXMenu" && !submenus[0].secure else { throw DriverCompoundStop.incomplete }
                return path // A stale disabled leaf may be tried exactly once.
            }
            guard node.enabled else { throw DriverCompoundStop.disabled }
            guard submenus.count < 2 else { throw DriverCompoundStop.ambiguous }
            guard let submenu = submenus.first else { return nil }
            guard submenu.role == "AXMenu", !submenu.secure else { throw DriverCompoundStop.incomplete }
            container = submenu.token
        }
        return nil
    }

    static func exact(_ selector: DriverCompoundSelector, container: String,
                      complete: Bool, ownerProved: Bool,
                      nodes: [DriverCompoundRawNode]) throws -> DriverCompoundRawNode {
        guard complete, ownerProved, ["title", "description"].contains(selector.source) else {
            throw DriverCompoundStop.incomplete
        }
        let matches = nodes.filter { node in
            let label = selector.source == "title" ? node.title : node.description
            return node.active && DriverCompoundRaw.equal(node.parent, container) &&
                DriverCompoundRaw.equal(node.role, selector.role) &&
                label.map { DriverCompoundRaw.equal($0, selector.label) } == true
        }
        guard matches.count < 2 else { throw DriverCompoundStop.ambiguous }
        guard let node = matches.first else { throw DriverCompoundStop.missing }
        guard !node.secure else { throw DriverCompoundStop.secure }
        guard node.enabled else { throw DriverCompoundStop.disabled }
        return node
    }
}

enum DriverCompoundBoundary {
    private static let confusables: [String: String] = [
        "а": "a",
        "α": "a",
        "ɑ": "a",
        "ᴀ": "a",
        "ⱥ": "a",
        "ʙ": "b",
        "ƀ": "b",
        "ƃ": "b",
        "с": "c",
        "ϲ": "c",
        "ⅽ": "c",
        "ᴄ": "c",
        "ȼ": "c",
        "ԁ": "d",
        "ⅾ": "d",
        "ᴅ": "d",
        "đ": "d",
        "ƌ": "d",
        "ð": "d",
        "е": "e",
        "ε": "e",
        "ϵ": "e",
        "ҽ": "e",
        "℮": "e",
        "ɛ": "e",
        "ᴇ": "e",
        "ɇ": "e",
        "ɘ": "e",
        "ե": "e",
        "է": "e",
        "ϝ": "f",
        "ꜰ": "f",
        "ɡ": "g",
        "ց": "g",
        "ɢ": "g",
        "ǥ": "g",
        "һ": "h",
        "հ": "h",
        "ʜ": "h",
        "ħ": "h",
        "і": "i",
        "ι": "i",
        "ӏ": "i",
        "ⅰ": "i",
        "ı": "i",
        "ɪ": "i",
        "ɨ": "i",
        "ј": "j",
        "ϳ": "j",
        "ᴊ": "j",
        "ɉ": "j",
        "κ": "k",
        "к": "k",
        "ᴋ": "k",
        "ⅼ": "l",
        "Ӏ": "l",
        "ʟ": "l",
        "ł": "l",
        "ƚ": "l",
        "ƛ": "l",
        "м": "m",
        "ⅿ": "m",
        "ᴍ": "m",
        "ո": "n",
        "п": "n",
        "ɴ": "n",
        "о": "o",
        "ο": "o",
        "օ": "o",
        "σ": "o",
        "ᴏ": "o",
        "ø": "o",
        "р": "p",
        "ρ": "p",
        "ᴘ": "p",
        "ք": "p",
        "ꞯ": "q",
        "г": "r",
        "ᴦ": "r",
        "ʀ": "r",
        "ɍ": "r",
        "ր": "r",
        "ѕ": "s",
        "ꜱ": "s",
        "տ": "s",
        "т": "t",
        "τ": "t",
        "ᴛ": "t",
        "ŧ": "t",
        "ⱦ": "t",
        "ʈ": "t",
        "υ": "u",
        "ս": "u",
        "ᴜ": "u",
        "ʉ": "u",
        "ν": "v",
        "ѵ": "v",
        "ⅴ": "v",
        "ᴠ": "v",
        "ԝ": "w",
        "ա": "w",
        "ᴡ": "w",
        "х": "x",
        "χ": "x",
        "ⅹ": "x",
        "у": "y",
        "γ": "y",
        "ʏ": "y",
        "ɏ": "y",
        "ᴢ": "z",
        "ƶ": "z",
        "ƻ": "z",
        "ƾ": "z"
    ]
    // Card, account, ID, expiry and secret words for D5's value echo.
    static let sensitiveLabel = #"\b(?:pay|card|cc-|credit|debit|cvv|cvc|expir|exp\b|mm/yy|iban|routing|account|ssn|social security|passw|passcode|pin|otp|secret|security code|billing|bank|secure)"#
    static func normalize(_ input: String) -> String {
        let folded = input.precomposedStringWithCompatibilityMapping.uppercased().lowercased()
            .replacingOccurrences(of: #"[\p{Cf}\p{Default_Ignorable_Code_Point}]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"[\p{Z}\p{Pd}_\s\x{2212}]+"#, with: " ", options: .regularExpression)
            .decomposedStringWithCompatibilityMapping.lowercased()
            .replacingOccurrences(of: #"[\p{M}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]"#, with: "", options: .regularExpression)
        return folded.unicodeScalars.map { confusables[String($0)] ?? String($0) }.joined()
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
