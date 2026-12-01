import Foundation

/// Catalog reads are injectable independently of chat/mutation APIs.
@MainActor
protocol ManagedCatalogTransport: AnyObject {
    func describeEnvironment() async throws -> EnvironmentDescriptor
    func listManagedProjects() async throws -> [ManagedProject]
    func listManagedThreads(projectId: String) async throws -> [ManagedThread]
}
extension BridgeConnection: ManagedCatalogTransport {}

/// A disposable display cache; corrupt data must never prevent device records loading.
struct ManagedCatalogCache: Codable {
    var version = 1
    var endpointID: String
    var environmentID: String
    var projects: [Project]
    var threads: [String: [Thread]]

    struct Project: Codable {
        var id: String
        var canonicalRoot: String
        var name: String
        var createdAt: String
        var updatedAt: String
        init(_ value: ManagedProject) {
            id = value.id; canonicalRoot = value.canonicalRoot; name = value.name
            createdAt = value.createdAt; updatedAt = value.updatedAt
        }
        var value: ManagedProject { ManagedProject(id: id, canonicalRoot: canonicalRoot, name: name, createdAt: createdAt, updatedAt: updatedAt) }
    }
    struct Thread: Codable {
        var id: String
        var projectId: String
        var providerId: String
        var model: String?
        var title: String
        var cwd: String
        var status: String
        var revision: String
        var createdAt: String
        var updatedAt: String
        init(_ value: ManagedThread) {
            id = value.id; projectId = value.projectId; providerId = value.providerId; model = value.model
            title = value.title; cwd = value.cwd; status = value.status; revision = value.revision
            createdAt = value.createdAt; updatedAt = value.updatedAt
        }
        var value: ManagedThread {
            ManagedThread(id: id, projectId: projectId, providerId: providerId, model: model, title: title,
                          cwd: cwd, status: status, revision: revision, createdAt: createdAt, updatedAt: updatedAt)
        }
    }

    init(endpointID: String, environmentID: String, projects: [ManagedProject], threads: [String: [ManagedThread]]) {
        self.endpointID = endpointID; self.environmentID = environmentID
        self.projects = projects.map(Project.init)
        self.threads = threads.mapValues { $0.map(Thread.init) }
    }
    var projectValues: [ManagedProject] { projects.map(\.value) }
    var threadValues: [String: [ManagedThread]] { threads.mapValues { $0.map(\.value) } }
}

struct ManagedCatalogStorage {
    let directory: URL
    private let maximumBytes = 32 * 1024 * 1024

    func url(deviceID: String) -> URL {
        // Encode opaque device identifiers; never interpret them as paths.
        let key = Data(deviceID.utf8).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("managed-catalog-v1", isDirectory: true).appendingPathComponent(key + ".json")
    }
    func load(deviceID: String, endpointID: String) -> ManagedCatalogCache? {
        let file = url(deviceID: deviceID)
        guard let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= maximumBytes,
              let data = try? Data(contentsOf: file), data.count <= maximumBytes,
              let value = try? JSONDecoder().decode(ManagedCatalogCache.self, from: data),
              value.version == 1, value.endpointID == endpointID,
              Set(value.projects.map(\.id)).count == value.projects.count else { return nil }
        let projectIDs = Set(value.projects.map(\.id))
        guard value.threads.allSatisfy({ id, rows in
            projectIDs.contains(id) && rows.allSatisfy { $0.projectId == id } && Set(rows.map(\.id)).count == rows.count
        }) else { return nil }
        return value
    }
    func save(_ value: ManagedCatalogCache, deviceID: String) throws {
        let data = try JSONEncoder().encode(value)
        guard data.count <= maximumBytes else { throw CocoaError(.fileWriteOutOfSpace) }
        let file = url(deviceID: deviceID)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
    }
    func remove(deviceID: String) throws {
        let file = url(deviceID: deviceID)
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }
}
