// Packs still pictures into one HEIC desktop picture that follows the time of day, the same way
// macOS's own dynamic wallpapers do (an apple_desktop:h24 table of picture index and time).
// Usage: make-heic out.heic H:image.jpg [H:image.jpg ...]   (H is the hour, 0–24)
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2 else { print("usage: make-heic out.heic H:image.jpg ..."); exit(1) }
let out = URL(fileURLWithPath: args[0])
let items: [(Double, URL)] = args.dropFirst().map {
    let p = $0.split(separator: ":", maxSplits: 1)
    return (Double(p[0])!, URL(fileURLWithPath: String(p[1])))
}
guard let dest = CGImageDestinationCreateWithURL(out as CFURL, UTType.heic.identifier as CFString, items.count, nil) else { exit(2) }

let table: [String: Any] = [
    "ti": items.enumerated().map { ["i": $0.offset, "t": $0.element.0 / 24.0] },
    "ap": ["d": items.firstIndex { $0.0 == 13 } ?? 0, "l": items.firstIndex { $0.0 == 21.5 } ?? 0],
]
let plist = try PropertyListSerialization.data(fromPropertyList: table, format: .binary, options: 0)
let ns = "http://ns.apple.com/namespace/1.0/" as CFString
let meta = CGImageMetadataCreateMutable()
CGImageMetadataRegisterNamespaceForPrefix(meta, ns, "apple_desktop" as CFString, nil)
let tag = CGImageMetadataTagCreate(ns, "apple_desktop" as CFString, "h24" as CFString, .string, plist.base64EncodedString() as CFString)!
CGImageMetadataSetTagWithPath(meta, nil, "apple_desktop:h24" as CFString, tag)

let opts = [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary
for (n, (_, url)) in items.enumerated() {
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { print("can't read \(url.path)"); exit(3) }
    if n == 0 { CGImageDestinationAddImageAndMetadata(dest, img, meta, opts) } else { CGImageDestinationAddImage(dest, img, opts) }
}
print(CGImageDestinationFinalize(dest) ? "wrote \(out.path)" : "failed")
