// The real guard key: one in this Mac's Secure Enclave that needs a current
// fingerprint for every use. Never built or run by a test.

import CryptoKit
import Foundation
import LocalAuthentication
import Security

struct SecureEnclaveVault: Vault {
    func newKey() throws -> (blob: Data, publicKey: P256.KeyAgreement.PublicKey) {
        var error: Unmanaged<CFError>?
        guard
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage, .biometryCurrentSet], &error)
        else { throw Refusal("Could not describe the key's protection.") }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
        return (key.dataRepresentation, key.publicKey)
    }

    func agree(blob: Data, peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret
    {
        let context = LAContext()
        context.localizedReason = reason
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(
            dataRepresentation: blob, authenticationContext: context)
        return try key.sharedSecretFromKeyAgreement(with: peer)
    }
}

@main
enum UpdateKey {
    static func main() {
        run(SecureEnclaveVault())
    }
}
