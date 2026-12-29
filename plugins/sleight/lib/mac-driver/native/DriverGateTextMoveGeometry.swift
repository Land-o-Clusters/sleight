import ApplicationServices
import Foundation

struct DriverMoveSplice {
    let cut: NSRange
    let insert: NSRange
    let insertion: String
    let selected: String
    let leadingUnits: Int

    // WD5: only the characters immediately adjoining either edit shape it.
    init?(source: NSString, selection: NSRange, destination: NSString, line: NSRange, sameWindow: Bool) {
        guard selection.length > 0, Self.valid(selection, in: source),
              let drop = Self.lineEnd(line, in: destination) else { return nil }
        let word = source.substring(with: selection)
        let blank = sameWindow ? word.utf16.allSatisfy(Self.sameWindowWhitespace) :
            word.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard !blank else { return nil }
        func char(_ text: NSString, _ index: Int) -> UInt16? {
            index >= 0 && index < text.length ? text.character(at: index) : nil
        }
        func newline(_ c: UInt16?) -> Bool { c == 10 || c == 13 }
        func wordChar(_ c: UInt16?) -> Bool {
            guard let scalar = c.flatMap({ UnicodeScalar(Int($0)) }) else { return false }
            if !sameWindow { return CharacterSet.alphanumerics.contains(scalar) }
            // Match drag.js's [\p{L}\p{N}] test on one UTF-16 unit.
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber: return true
            default: return false
            }
        }
        var start = selection.location, end = NSMaxRange(selection)
        let left = char(source, start - 1), right = char(source, end)
        if right == 32 && (left == nil || left == 32 || newline(left)) { end += 1 }
        else if left == 32 && (right == nil || newline(right)) { start -= 1 }
        let leadingSpace = sameWindow ? Self.sameWindowWhitespace(word.utf16.first) : word.first?.isWhitespace == true
        let trailingSpace = sameWindow ? Self.sameWindowWhitespace(word.utf16.last) : word.last?.isWhitespace == true
        let prefix = wordChar(char(destination, drop - 1)) && !leadingSpace ? " " : ""
        var suffix = wordChar(char(destination, drop)) && !trailingSpace ? " " : ""
        let endsInNewline = sameWindow ? newline(char(word as NSString, word.utf16.count - 1)) :
            word.last == "\n" || word.last == "\r"
        if drop == destination.length && newline(char(destination, drop - 1)) && !endsInNewline {
            suffix = char(destination, drop - 1) == 13 ? "\r" : "\n"
        }
        cut = NSRange(location: start, length: end - start)
        insert = NSRange(location: drop, length: 0)
        insertion = prefix + word + suffix
        selected = word
        leadingUnits = prefix.utf16.count
    }

    static func lineEnd(_ line: NSRange, in value: NSString) -> Int? {
        guard valid(line, in: value) else { return nil }
        var end = NSMaxRange(line)
        while end > line.location, [10, 13].contains(value.character(at: end - 1)) { end -= 1 }
        return end
    }

    // The same-window route inherits ECMAScript's whitespace test in drag.js.
    static func sameWindowWhitespace(_ unit: UInt16?) -> Bool {
        guard let unit else { return false }
        switch unit {
        case 0x0009...0x000D, 0x0020, 0x00A0, 0x1680, 0x2000...0x200A, 0x2028...0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
            return true
        default: return false
        }
    }

    private static func valid(_ range: NSRange, in value: NSString) -> Bool {
        range.location >= 0 && range.location <= value.length && range.length >= 0 && range.length <= value.length - range.location
    }
}
