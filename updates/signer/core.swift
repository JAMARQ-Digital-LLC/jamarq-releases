// The update signing key: an Ed25519 key kept on disk, encrypted to a key that
// never leaves this Mac and needs a fingerprint for each use.
//
// This file holds everything except where that second key lives. It is built
// with secure-enclave.swift for real use, and with test/standin.swift, a key in
// software, for the tests.

import CryptoKit
import Foundation

/// The key that guards the signing key.
protocol Vault {
    /// A new guard key: what to keep on disk, and its public half.
    func newKey() throws -> (blob: Data, publicKey: P256.KeyAgreement.PublicKey)
    /// The secret shared with `peer`. For the real key this asks for a
    /// fingerprint, showing `reason`.
    func agree(blob: Data, peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret
}

/// The longest payload signed, and the longest input a release of two can be.
let maxPayload = 65536
let maxReleaseInput = 2 * ((maxPayload + 2) / 3 * 4) + 1024

/// What `can` answers yes to.
private let commands: Set<String> = [
    "make", "make-spare", "restore", "public", "sign", "sign-release", "can",
]

struct Refusal: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

/// The file on this Mac. Nothing in it is usable without the guard key.
struct KeyFile: Codable {
    var format: Int
    var publicKey: String
    var guardKey: Data
    var ephemeralPublic: Data
    var sealed: Data
}

/// The copy the owner keeps off this Mac. It is the key itself.
struct OfflineCopy: Codable {
    var format: Int
    var publicKey: String
    var privateKey: String
}

func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
}

func unhex(_ text: String) -> Data? {
    guard text.count % 2 == 0 else { return nil }
    var out = Data()
    var index = text.startIndex
    while index < text.endIndex {
        let next = text.index(index, offsetBy: 2)
        guard let byte = UInt8(text[index..<next], radix: 16) else { return nil }
        out.append(byte)
        index = next
    }
    return out
}

private func sealingKey(_ shared: SharedSecret, _ publicKey: Data) -> SymmetricKey {
    shared.hkdfDerivedSymmetricKey(
        using: SHA256.self, salt: Data("jamarq-update-key-v1".utf8), sharedInfo: publicKey,
        outputByteCount: 32)
}

/// Encrypts `key` to a new guard key. Needs no fingerprint.
func wrap(_ key: Curve25519.Signing.PrivateKey, _ vault: Vault) throws -> KeyFile {
    let publicKey = key.publicKey.rawRepresentation
    let (blob, guardPublic) = try vault.newKey()
    let ephemeral = P256.KeyAgreement.PrivateKey()
    let shared = try ephemeral.sharedSecretFromKeyAgreement(with: guardPublic)
    let box = try AES.GCM.seal(
        key.rawRepresentation, using: sealingKey(shared, publicKey), authenticating: publicKey)
    return KeyFile(
        format: 1, publicKey: hex(publicKey), guardKey: blob,
        ephemeralPublic: ephemeral.publicKey.rawRepresentation, sealed: box.combined!)
}

/// The signing key from its file, after a fingerprint.
func unwrap(_ file: KeyFile, _ vault: Vault, reason: String) throws -> Curve25519.Signing.PrivateKey
{
    let peer = try P256.KeyAgreement.PublicKey(rawRepresentation: file.ephemeralPublic)
    let shared: SharedSecret
    do {
        shared = try vault.agree(blob: file.guardKey, peer: peer, reason: reason)
    } catch {
        throw Refusal(
            """
            The key was not released: \(error.localizedDescription)
            If fingerprints were added or removed since the key was stored, this stored key \
            can never be used again: run restore with the offline copy.
            """)
    }
    guard let publicKey = unhex(file.publicKey),
        let box = try? AES.GCM.SealedBox(combined: file.sealed),
        let raw = try? AES.GCM.open(
            box, using: sealingKey(shared, publicKey), authenticating: publicKey),
        let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw),
        key.publicKey.rawRepresentation == publicKey
    else { throw Refusal("The key file is damaged: run restore with the offline copy.") }
    return key
}

/// The checked fields of a manifest's payload that a prompt may name.
struct Manifest {
    var app: String
    var version: String
    var platform: String
}

/// Reads those fields. Anything that is not a manifest's payload is not signed.
func checkedManifest(_ payload: Data) throws -> Manifest {
    let refusal = Refusal("That is not an update manifest, so it was not signed.")
    func matches(_ value: Any?, _ pattern: String) -> String? {
        guard let text = value as? String,
            text.range(of: "^(?:\(pattern))$", options: .regularExpression) != nil,
            !text.contains("\n")
        else { return nil }
        return text
    }
    let number = "(0|[1-9][0-9]{0,8})"
    guard payload.count <= maxPayload,
        let json = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
        json["format"] as? Int == 1,
        let app = matches(json["app"], "[a-z0-9][a-z0-9-]{0,39}"),
        let platform = matches(json["platform"], "macos-aarch64|windows-x86_64"),
        let version = matches(json["version"], "\(number)\\.\(number)\\.\(number)"),
        matches(json["sha256"], "[0-9a-f]{64}") != nil,
        json["size"] is Int
    else { throw refusal }
    return Manifest(app: app, version: version, platform: platform)
}

/// What a manifest says, for the fingerprint prompt.
func describe(_ payload: Data) throws -> String {
    let manifest = try checkedManifest(payload)
    return "sign \(manifest.app) \(manifest.version) for \(manifest.platform)"
}

/// A release on standard input: a JSON array of one or two payloads in base64.
/// Returns them with the words for the one prompt that covers them all.
func release(_ input: Data) throws -> (payloads: [Data], reason: String) {
    let refusal = Refusal(
        "That is not one release of one or two update manifests, so nothing was signed.")
    guard input.count <= maxReleaseInput,
        let texts = try? JSONSerialization.jsonObject(with: input) as? [String],
        (1...2).contains(texts.count)
    else { throw refusal }
    let payloads = try texts.map { text -> Data in
        guard let payload = Data(base64Encoded: text) else { throw refusal }
        return payload
    }
    let manifests = try payloads.map { try checkedManifest($0) }
    let first = manifests[0]
    let platforms = Set(manifests.map(\.platform))
    guard platforms.count == manifests.count,
        manifests.allSatisfy({ $0.app == first.app && $0.version == first.version })
    else { throw refusal }
    // In a fixed order, whichever order they came in.
    let computers = [("macos-aarch64", "Mac"), ("windows-x86_64", "Windows")]
        .filter { platforms.contains($0.0) }
        .map(\.1)
        .joined(separator: " and ")
    return (payloads, "sign \(first.app) \(first.version) for \(computers)")
}

/// Standard input, read no further than one byte past `limit`.
private func standardInput(upTo limit: Int) throws -> Data {
    var data = Data()
    while data.count <= limit {
        guard
            let more = try FileHandle.standardInput.read(upToCount: limit + 1 - data.count),
            !more.isEmpty
        else { break }
        data.append(more)
    }
    return data
}

/// Writes a file only its owner can read, never over another.
func writeNew(_ data: Data, to url: URL) throws {
    let descriptor = open(url.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
    guard descriptor >= 0 else {
        throw Refusal("Could not create \(url.path): \(String(cString: strerror(errno)))")
    }
    let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    try handle.write(contentsOf: data)
    try handle.synchronize()
}

private func encoded<T: Encodable>(_ value: T) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    return try encoder.encode(value) + Data("\n".utf8)
}

private func decoded<T: Decodable>(_ type: T.Type, _ url: URL) throws -> T {
    do {
        return try JSONDecoder().decode(type, from: Data(contentsOf: url))
    } catch {
        throw Refusal("Could not read \(url.path): \(error.localizedDescription)")
    }
}

/// An offline copy inside a repository could be committed.
private func insideRepository(_ url: URL) -> Bool {
    var folder = url.standardizedFileURL.deletingLastPathComponent().resolvingSymlinksInPath()
    while folder.path != "/" {
        if FileManager.default.fileExists(atPath: folder.appendingPathComponent(".git").path) {
            return true
        }
        folder.deleteLastPathComponent()
    }
    return false
}

private func writeOfflineCopy(_ key: Curve25519.Signing.PrivateKey, _ url: URL) throws {
    if insideRepository(url) {
        throw Refusal("The offline copy must not be written inside a repository.")
    }
    try writeNew(
        encoded(
            OfflineCopy(
                format: 1, publicKey: hex(key.publicKey.rawRepresentation),
                privateKey: hex(key.rawRepresentation))),
        to: url)
}

/// Stores `key` under a new guard key, then proves with a fingerprint that it
/// comes back, before the old file (if any) is given up.
private func store(_ key: Curve25519.Signing.PrivateKey, at url: URL, _ vault: Vault) throws {
    let file = try wrap(key, vault)
    let fresh = url.appendingPathExtension("new")
    try? FileManager.default.removeItem(at: fresh)
    try FileManager.default.createDirectory(
        at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700])
    try writeNew(encoded(file), to: fresh)
    do {
        _ = try unwrap(
            try decoded(KeyFile.self, fresh), vault, reason: "check the stored update key")
    } catch {
        try? FileManager.default.removeItem(at: fresh)
        throw error
    }
    guard rename(fresh.path, url.path) == 0 else {
        throw Refusal("Could not put the key file in place at \(url.path).")
    }
}

private func say(_ line: String) {
    FileHandle.standardError.write(Data("\(line)\n".utf8))
}

private let usage = """
    update-key make --offline-copy <file> [--key <file>]
    update-key make-spare --offline-copy <file>
    update-key restore --offline-copy <file> [--key <file>]
    update-key public [--key <file>]
    update-key sign [--key <file>]        (the payload on standard input)
    update-key sign-release [--key <file>]  (a JSON array of base64 payloads)
    update-key can <command>
    """

func command(_ arguments: [String], _ vault: Vault) throws {
    // Says whether this build knows a command, so a caller can tell an old one.
    if arguments.first == "can" {
        guard arguments.count == 2, commands.contains(arguments[1]) else { throw Refusal(usage) }
        return
    }
    var options: [String: String] = [:]
    var rest = arguments.dropFirst()
    while let name = rest.popFirst() {
        guard ["--key", "--offline-copy"].contains(name), let value = rest.popFirst() else {
            throw Refusal(usage)
        }
        options[name] = value
    }
    let keyURL =
        options["--key"].map { URL(fileURLWithPath: $0) }
        ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
            "Library/Application Support/JAMARQ Updates/signing-key.json")
    func offlineURL() throws -> URL {
        guard let path = options["--offline-copy"] else { throw Refusal(usage) }
        return URL(fileURLWithPath: path)
    }
    func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    switch arguments.first {
    case "make":
        let offline = try offlineURL()
        if exists(keyURL) {
            throw Refusal("There is already a key at \(keyURL.path). Nothing was made.")
        }
        let key = Curve25519.Signing.PrivateKey()
        // The copy first: a key that cannot be restored must never sign.
        try writeOfflineCopy(key, offline)
        do {
            try store(key, at: keyURL, vault)
        } catch {
            say("The offline copy was written, but the key was not stored on this Mac.")
            say("Keep the copy, and run restore with it once the problem is fixed.")
            throw error
        }
        say("Made. Move \(offline.path) off this Mac now: it cannot be written again.")
        print(hex(key.publicKey.rawRepresentation))

    case "make-spare":
        let offline = try offlineURL()
        let key = Curve25519.Signing.PrivateKey()
        try writeOfflineCopy(key, offline)
        say("Made. The spare is only in \(offline.path): move it off this Mac.")
        print(hex(key.publicKey.rawRepresentation))

    case "restore":
        let copy = try decoded(OfflineCopy.self, try offlineURL())
        guard copy.format == 1, let raw = unhex(copy.privateKey),
            let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw),
            hex(key.publicKey.rawRepresentation) == copy.publicKey
        else { throw Refusal("The offline copy is damaged: its two halves do not match.") }
        if exists(keyURL), try decoded(KeyFile.self, keyURL).publicKey != copy.publicKey {
            throw Refusal("\(keyURL.path) holds a different key. Move it away first.")
        }
        try store(key, at: keyURL, vault)
        say("Restored.")
        print(copy.publicKey)

    case "public":
        print(try decoded(KeyFile.self, keyURL).publicKey)

    case "sign":
        let payload = FileHandle.standardInput.readDataToEndOfFile()
        let reason = try describe(payload)
        let key = try unwrap(try decoded(KeyFile.self, keyURL), vault, reason: reason)
        FileHandle.standardOutput.write(try key.signature(for: payload))

    case "sign-release":
        let (payloads, reason) = try release(standardInput(upTo: maxReleaseInput))
        // One fingerprint releases the key, which then signs each payload.
        let key = try unwrap(try decoded(KeyFile.self, keyURL), vault, reason: reason)
        var signatures = Data()
        for payload in payloads {
            signatures.append(try key.signature(for: payload))
        }
        FileHandle.standardOutput.write(signatures)

    default:
        throw Refusal(usage)
    }
}

func run(_ vault: Vault) -> Never {
    do {
        try command(Array(CommandLine.arguments.dropFirst()), vault)
        exit(0)
    } catch let refusal as Refusal {
        say(refusal.message)
    } catch {
        say(error.localizedDescription)
    }
    exit(1)
}
