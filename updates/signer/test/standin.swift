// A guard key in software, for the tests: it protects nothing. STANDIN_PRINTS
// is which set of fingerprints is enrolled, and STANDIN_REFUSE a cancelled
// prompt. Each prompt's words go to the file STANDIN_PROMPTS names.

import CryptoKit
import Foundation

struct StandInVault: Vault {
    struct Blob: Codable {
        var prints: String
        var key: Data
    }

    let environment = ProcessInfo.processInfo.environment
    var prints: String { environment["STANDIN_PRINTS"] ?? "first" }

    func newKey() throws -> (blob: Data, publicKey: P256.KeyAgreement.PublicKey) {
        let key = P256.KeyAgreement.PrivateKey()
        let blob = try JSONEncoder().encode(Blob(prints: prints, key: key.rawRepresentation))
        return (blob, key.publicKey)
    }

    func agree(blob: Data, peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret
    {
        if let log = environment["STANDIN_PROMPTS"] {
            let before = (try? String(contentsOfFile: log, encoding: .utf8)) ?? ""
            try (before + reason + "\n").write(toFile: log, atomically: true, encoding: .utf8)
        }
        let stored = try JSONDecoder().decode(Blob.self, from: blob)
        if stored.prints != prints || environment["STANDIN_REFUSE"] != nil {
            throw Refusal("the fingerprint was not accepted")
        }
        return try P256.KeyAgreement.PrivateKey(rawRepresentation: stored.key)
            .sharedSecretFromKeyAgreement(with: peer)
    }
}

@main
enum StandIn {
    static func main() {
        run(StandInVault())
    }
}
