import Foundation
import Security

// Credentials stay in Keychain and process memory. No secret argv/files/logs.
let service = "dev.agent-bridge.desktop.relay"
let account = "private-relay-v1"
let backupAccount = "private-relay-v1-before-ip-20261201"
let targetURL = "https://47.121.193.181/"

func fail(_ message: String) -> Never {
    fputs(message + "\n", stderr)
    exit(1)
}
func query(_ account: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: service,
     kSecAttrAccount as String: account]
}
func read(_ account: String, optional: Bool = false) -> Data? {
    var request = query(account)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var value: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &value)
    if optional && status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = value as? Data else {
        fail("Keychain read failed: \(status)")
    }
    return data
}
func decode(_ data: Data) -> [String: Any] {
    guard let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let enabled = value["enabled"] as? Bool,
          let url = value["relay_url"] as? String,
          let key = value["access_key"] as? String,
          !key.isEmpty, key.utf8.count <= 256,
          !key.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
          url == "https://iroh.classktv.com/" || url == targetURL else {
        fail("Unexpected stored relay descriptor; no mutation performed")
    }
    _ = enabled
    return value
}
let previous = read(account)!
let previousValue = decode(previous)
if let backup = read(backupAccount, optional: true) {
    let backupValue = decode(backup)
    guard backupValue["access_key"] as? String == previousValue["access_key"] as? String else {
        fail("Existing backup does not match credential; no mutation performed")
    }
} else {
    var item = query(backupAccount)
    item[kSecValueData as String] = previous
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess else { fail("Keychain backup failed: \(status)") }
    guard read(backupAccount) == previous else { fail("Keychain backup verification failed") }
}
var next = previousValue
next["enabled"] = true
next["relay_url"] = targetURL
guard let encoded = try? JSONSerialization.data(withJSONObject: next, options: [.sortedKeys]) else {
    fail("Configuration encoding failed")
}
let status = SecItemUpdate(query(account) as CFDictionary, [kSecValueData as String: encoded] as CFDictionary)
guard status == errSecSuccess else { fail("Keychain update failed: \(status)") }
let saved = decode(read(account)!)
guard saved["relay_url"] as? String == targetURL,
      saved["enabled"] as? Bool == true,
      saved["access_key"] as? String == previousValue["access_key"] as? String else {
    let restored = SecItemUpdate(query(account) as CFDictionary, [kSecValueData as String: previous] as CFDictionary)
    fail("Verification failed; restore status: \(restored)")
}
print("{\"enabled\":true,\"relay_url\":\"https://47.121.193.181/\",\"has_access_key\":true}")
print("access_key_preserved=true; backup_stored_in_keychain=true")
