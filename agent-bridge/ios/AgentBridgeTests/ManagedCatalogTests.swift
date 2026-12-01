import XCTest
@testable import AgentBridge

@MainActor
final class ManagedCatalogTests: XCTestCase {
    private func storage() throws -> DeviceStorage {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let result = DeviceStorage(directory: directory)
        try result.save(DeviceSnapshot(devices: [PairedMac(id: "a", name: "Mac", endpointID: "endpoint-a")], selectedDeviceID: "a"))
        return result
    }
    private func project(_ id: String) -> ManagedProject {
        ManagedProject(id: id, canonicalRoot: "/repo/" + id, name: id, createdAt: "2026-12-01", updatedAt: "2026-12-01")
    }
    private func thread(_ project: String, title: String = "Saved conversation") -> ManagedThread {
        ManagedThread(id: "t-" + project, projectId: project, providerId: "codex", model: nil, title: title,
                      cwd: "/repo/" + project, status: "idle", revision: "1", createdAt: "2026-12-01", updatedAt: "2026-12-01")
    }
    private func eventually(_ predicate: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while !predicate(), ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(predicate(), file: file, line: line)
    }
    private func seed(_ storage: DeviceStorage, projects: [ManagedProject], threads: [String: [ManagedThread]]) throws {
        try ManagedCatalogStorage(directory: storage.directory).save(
            ManagedCatalogCache(endpointID: "endpoint-a", environmentID: "env", projects: projects, threads: threads), deviceID: "a")
    }

    func testCacheRestoresBeforeConnectingAndCannotCrossEndpointsOrDevices() throws {
        let storage = try storage()
        try seed(storage, projects: [project("p")], threads: ["p": [thread("p")]])
        let store = AppStore(storage: storage, autoConnect: false)
        XCTAssertEqual(store.managedProjects["a"]?.first?.name, "p")
        XCTAssertEqual(store.managedThreads["a"]?["p"]?.first?.title, "Saved conversation")
        XCTAssertNil(store.managedThreads["b"])
        let cache = ManagedCatalogStorage(directory: storage.directory)
        XCTAssertNil(cache.load(deviceID: "a", endpointID: "different-endpoint"))
        XCTAssertNil(cache.load(deviceID: "b", endpointID: "endpoint-a"))
    }

    func testCorruptOrFutureCacheDoesNotBreakDeviceRecords() throws {
        let storage = try storage()
        let cache = ManagedCatalogStorage(directory: storage.directory)
        try seed(storage, projects: [project("p")], threads: [:])
        try Data("not JSON".utf8).write(to: cache.url(deviceID: "a"))
        let store = AppStore(storage: storage, autoConnect: false)
        XCTAssertEqual(store.devices.count, 1)
        XCTAssertNil(store.storageError)
        XCTAssertNil(store.managedProjects["a"])
        var future = ManagedCatalogCache(endpointID: "endpoint-a", environmentID: "env", projects: [], threads: [:])
        future.version = 99
        try cache.save(future, deviceID: "a")
        XCTAssertNil(cache.load(deviceID: "a", endpointID: "endpoint-a"))
    }

    func testConcurrentRefreshCoalescesAndPublishesBeforeSlowProjectsFinish() async throws {
        let storage = try storage()
        let remote = ManagedCatalogRemote()
        remote.projects = (1...6).map { project("p\($0)") }
        remote.blockThreads = true
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus()
        let first = Task { await store.refreshManagedCatalog(deviceID: "a") }
        await eventually { remote.pending.count == 2 }
        let second = Task { await store.refreshManagedCatalog(deviceID: "a") }
        await Task.yield()
        XCTAssertEqual(remote.environmentCalls, 1)
        XCTAssertEqual(remote.projectCalls, 1)
        XCTAssertEqual(store.managedProjects["a"]?.count, 6)
        remote.complete("p1", rows: [thread("p1")])
        await eventually { store.managedThreads["a"]?["p1"]?.count == 1 && remote.threadCalls.count == 3 }
        XCTAssertNil(store.managedThreads["a"]?["p4"])
        // Incremental results are durable even while another project is still waiting.
        XCTAssertEqual(AppStore(storage: storage, autoConnect: false).managedThreads["a"]?["p1"]?.count, 1)
        remote.complete("p2", rows: [])
        await eventually { remote.threadCalls.count == 4 }
        for id in Array(remote.pending.keys) { remote.complete(id, rows: [thread(id)]) }
        await eventually { remote.threadCalls.count == 6 }
        for id in Array(remote.pending.keys) { remote.complete(id, rows: [thread(id)]) }
        await first.value; await second.value
        XCTAssertEqual(remote.maximumActive, 2)
        XCTAssertEqual(remote.threadCalls.count, 6)
        XCTAssertEqual(Set(remote.threadCalls).count, 6)
        XCTAssertNil(store.managedCatalogError["a"])
    }

    func testPartialFailureKeepsCachedProjectWhileUpdatingOthers() async throws {
        let storage = try storage()
        try seed(storage, projects: [project("p1"), project("p2")], threads: ["p1": [thread("p1")], "p2": [thread("p2")]])
        let remote = ManagedCatalogRemote()
        remote.projects = [project("p1"), project("p2")]
        remote.rows = ["p1": [thread("p1", title: "New")]]
        remote.failedProjects = ["p2"]
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus(); await store.refreshManagedCatalog(deviceID: "a")
        XCTAssertEqual(store.managedThreads["a"]?["p1"]?.first?.title, "New")
        XCTAssertEqual(store.managedThreads["a"]?["p2"]?.first?.title, "Saved conversation")
        XCTAssertNotNil(store.managedCatalogError["a"])
        let restored = AppStore(storage: storage, autoConnect: false)
        XCTAssertEqual(restored.managedThreads["a"]?["p1"]?.first?.title, "New")
        XCTAssertEqual(restored.managedThreads["a"]?["p2"]?.first?.title, "Saved conversation")
    }

    func testSuccessfulEmptyThreadsAndProjectsAreAuthoritative() async throws {
        let storage = try storage()
        try seed(storage, projects: [project("p")], threads: ["p": [thread("p")]])
        let remote = ManagedCatalogRemote(); remote.projects = [project("p")]
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus(); await store.refreshManagedCatalog(deviceID: "a")
        XCTAssertEqual(store.managedThreads["a"]?["p"], [])
        remote.projects = []
        await store.refreshManagedCatalog(deviceID: "a")
        let restored = AppStore(storage: storage, autoConnect: false)
        XCTAssertEqual(restored.managedProjects["a"], [])
        XCTAssertEqual(restored.managedThreads["a"], [:])
        XCTAssertEqual(remote.projectCalls, 2, "Explicit refresh must not be skipped by cache")
    }

    func testRemovalCancelsPublicationAndDeletesOnlyItsCache() async throws {
        let storage = try storage()
        try seed(storage, projects: [project("p")], threads: ["p": [thread("p")]])
        let cache = ManagedCatalogStorage(directory: storage.directory)
        try cache.save(ManagedCatalogCache(endpointID: "endpoint-b", environmentID: "env", projects: [], threads: [:]), deviceID: "b")
        let remote = ManagedCatalogRemote(); remote.projects = [project("p")]; remote.blockThreads = true
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus()
        let task = Task { await store.refreshManagedCatalog(deviceID: "a") }
        await eventually { remote.pending.count == 1 }
        store.removeDevice("a")
        remote.complete("p", rows: [thread("p", title: "Late")])
        await task.value
        XCTAssertNil(store.managedProjects["a"])
        XCTAssertNil(store.managedThreads["a"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: cache.url(deviceID: "a").path))
        XCTAssertNotNil(cache.load(deviceID: "b", endpointID: "endpoint-b"))
    }

    func testBackgroundGenerationRejectsLateResultsAndAllowsNewRefresh() async throws {
        let storage = try storage()
        try seed(storage, projects: [project("p")], threads: ["p": [thread("p")]])
        let remote = ManagedCatalogRemote(); remote.projects = [project("p")]; remote.blockThreads = true
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus()
        let task = Task { await store.refreshManagedCatalog(deviceID: "a") }
        await eventually { remote.pending.count == 1 }
        store.suspendHealthChecks()
        remote.complete("p", rows: [thread("p", title: "Late")])
        await task.value
        XCTAssertEqual(store.managedThreads["a"]?["p"]?.first?.title, "Saved conversation")
        remote.blockThreads = false; remote.rows = ["p": [thread("p", title: "Fresh")]]
        store.reconnectIfNeeded()
        await eventually { store.managedThreads["a"]?["p"]?.first?.title == "Fresh" }
        store.suspendHealthChecks()
    }

    func testForcedRefreshDuringOldSnapshotQueuesOneFreshPass() async throws {
        let storage = try storage()
        let remote = ManagedCatalogRemote(); remote.projects = [project("p")]; remote.blockThreads = true
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus()
        let original = Task { await store.refreshManagedCatalog(deviceID: "a") }
        await eventually { remote.pending.count == 1 }
        remote.projects = [project("p"), project("new")]
        var forcedStarted = 0
        let firstForced = Task { forcedStarted += 1; await store.refreshManagedCatalog(deviceID: "a", force: true) }
        let secondForced = Task { forcedStarted += 1; await store.refreshManagedCatalog(deviceID: "a", force: true) }
        // Both callers must enter the shared owner before its stale result completes.
        await eventually { forcedStarted == 2 }
        remote.blockThreads = false
        remote.rows = ["p": [thread("p", title: "Fresh")], "new": [thread("new")]]
        remote.complete("p", rows: [thread("p", title: "Stale")])
        await original.value; await firstForced.value; await secondForced.value
        XCTAssertEqual(remote.projectCalls, 2)
        XCTAssertEqual(store.managedProjects["a"]?.count, 2)
        XCTAssertEqual(store.managedThreads["a"]?["p"]?.first?.title, "Fresh")
        XCTAssertEqual(store.managedThreads["a"]?["new"]?.count, 1)
    }

    func testEnvironmentChangeDoesNotReusePreviousDatabaseThreads() async throws {
        let storage = try storage()
        try seed(storage, projects: [project("p")], threads: ["p": [thread("p")]])
        let remote = ManagedCatalogRemote(); remote.environmentID = "replacement"; remote.projects = [project("p")]; remote.failedProjects = ["p"]
        let store = AppStore(storage: storage, autoConnect: false, connectionFactory: { _ in remote })
        await store.refreshMacStatus(); await store.refreshManagedCatalog(deviceID: "a")
        XCTAssertNil(store.managedThreads["a"]?["p"])
    }
}

@MainActor
private final class ManagedCatalogRemote: DeviceTransport, ManagedCatalogTransport {
    var projects: [ManagedProject] = []
    var rows: [String: [ManagedThread]] = [:]
    var environmentID = "env"
    var environmentCalls = 0
    var projectCalls = 0
    var threadCalls: [String] = []
    var failedProjects: Set<String> = []
    var blockThreads = false
    var pending: [String: CheckedContinuation<[ManagedThread], Error>] = [:]
    var active = 0
    var maximumActive = 0
    func connect() async -> ConnectionState { .connected }
    func reconnect() async -> ConnectionState { .connected }
    func disconnect() async {}
    func ping() async throws {}
    func listAgents() async throws -> [AgentInfo] { [] }
    func listAgentProjects(agentId: String) async throws -> [MacProject] { [] }
    func describeEnvironment() async throws -> EnvironmentDescriptor {
        environmentCalls += 1
        return EnvironmentDescriptor(environmentId: environmentID, serviceInstance: "instance", capabilities: ["managed_catalog_v1", "managed_execution_v1"])
    }
    func listManagedProjects() async throws -> [ManagedProject] { projectCalls += 1; return projects }
    func listManagedThreads(projectId: String) async throws -> [ManagedThread] {
        threadCalls.append(projectId); active += 1; maximumActive = max(maximumActive, active)
        defer { active -= 1 }
        if failedProjects.contains(projectId) { throw CocoaError(.fileReadUnknown) }
        if blockThreads { return try await withCheckedThrowingContinuation { pending[projectId] = $0 } }
        return rows[projectId] ?? []
    }
    func complete(_ project: String, rows: [ManagedThread]) { pending.removeValue(forKey: project)?.resume(returning: rows) }
}
