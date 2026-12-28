#if !DEBUG || !STUDIO_NATIVE_PROVENANCE_QA
#error("Native provenance probe is permitted only in the isolated debug QA target.")
#endif

import Foundation

/// Synthetic policy for the rejection-only JMC-79 ingress. No native route, file or secret access.
/// These facts must be built by the actual WebKit/native owner adapter, never decoded from JS.
struct NativeProbeOrigin: Equatable, Sendable {
    let scheme: String
    let host: String
    let port: Int
}

struct NativeProbeLocation: Equatable, Sendable {
    let origin: NativeProbeOrigin
    let path: String

    /// The pinned Studio config has no remote server or custom origin; refuse every other tuple.
    /// Empty root and slash are the same URL path. Do not normalize any other encoded path.
    init?(url: URL?) {
        guard let url,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "capacitor",
              parts.percentEncodedHost == "localhost",
              parts.port == nil,
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil
        else { return nil }
        let path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
        guard path == "/" || path == "/index.html" else { return nil }
        self.origin = NativeProbeOrigin(scheme: "capacitor", host: "localhost", port: 0)
        self.path = path
    }

    static func expected(localURL: URL, serverURL: URL, startURL: URL) -> NativeProbeLocation? {
        guard let local = NativeProbeLocation(url: localURL), local.path == "/",
              let server = NativeProbeLocation(url: serverURL), server == local,
              let start = NativeProbeLocation(url: startURL), start.origin == local.origin
        else { return nil }
        return start
    }
}

struct NativeProbeFacts: Sendable {
    let ownerCurrent: Bool
    let messageWebViewMatches: Bool
    let frameWebViewMatches: Bool
    let contentControllerMatches: Bool
    let contentWorldMatches: Bool
    let handlerNameMatches: Bool
    let isMainFrame: Bool
    let origin: NativeProbeOrigin
    let frameLocation: NativeProbeLocation?
    let currentLocation: NativeProbeLocation?
}

enum NativeProbeRefusal: Error, Equatable {
    case staleArm, inactiveOwner, wrongWebView, wrongController, wrongWorld, wrongHandler
    case subframe, wrongLocation, wrongOrigin, invalidBody
}

enum NativeProbeVerdict: Equatable, Sendable {
    /// Even qualified provenance reaches no operation.
    case unavailable
    case refused(NativeProbeRefusal)

    /// Do not expose host details, incoming body, origin or identity to JavaScript.
    var replyStatus: String {
        switch self {
        case .unavailable: return "unavailable"
        case .refused: return "refused"
        }
    }
}

final class NativeProbeArm {
    fileprivate init() {}
}

/// Main-actor, one-shot probe, not an authorization token for any other operation.
@MainActor final class NativeProbeGate {
    private final class ReadyVisit {}

    private enum Phase {
        case idle
        case provisional(AnyObject)
        case committed(AnyObject)
        case ready(ReadyVisit)
    }

    private let expected: NativeProbeLocation
    private var phase: Phase = .idle
    private var activeArm: NativeProbeArm?
    private var mostRecentArm: NativeProbeArm?

    init(expected: NativeProbeLocation) {
        self.expected = expected
    }

    /// Unexpected callbacks, failure, redirect, process termination or lost scene revoke readiness.
    func invalidate() {
        phase = .idle
        disarm()
    }

    /// Native callback only. Retain object identity, not a renderer ID or reusable frame identity.
    func beganNavigation(_ navigation: AnyObject?) {
        invalidate()
        guard let navigation else { return }
        phase = .provisional(navigation)
    }

    func committedNavigation(_ navigation: AnyObject?, location: NativeProbeLocation?) {
        guard let navigation, case .provisional(let pending) = phase,
              pending === navigation, location == expected
        else { invalidate(); return }
        phase = .committed(navigation)
    }

    func finishedNavigation(_ navigation: AnyObject?, location: NativeProbeLocation?) {
        guard let navigation, case .committed(let pending) = phase,
              pending === navigation, location == expected
        else { invalidate(); return }
        // Mint a fresh visit even if native callback identity is unexpectedly reused.
        phase = .ready(ReadyVisit())
        disarm()
    }

    /// Revoke only a previous arm when the native QA operator deliberately requests a new probe.
    func disarm() {
        activeArm = nil
        mostRecentArm = nil
    }

    func armForNativeGesture(ownerCurrent: Bool, location: NativeProbeLocation?) -> NativeProbeArm? {
        disarm()
        guard ownerCurrent, location == expected, case .ready = phase
        else { invalidate(); return nil }
        let arm = NativeProbeArm()
        activeArm = arm
        mostRecentArm = arm
        return arm
    }

    func isArmed(_ arm: NativeProbeArm) -> Bool {
        activeArm === arm
    }

    /// The adapter supplies body lazily only after the actual native provenance checks.
    func receive(arm: NativeProbeArm, facts: NativeProbeFacts, body: () -> Any) -> NativeProbeVerdict {
        guard activeArm === arm, case .ready(let document) = phase
        else { return .refused(.staleArm) }
        guard facts.ownerCurrent else { invalidate(); return .refused(.inactiveOwner) }
        guard facts.messageWebViewMatches, facts.frameWebViewMatches
        else { return .refused(.wrongWebView) }
        guard facts.contentControllerMatches else { return .refused(.wrongController) }
        guard facts.contentWorldMatches else { return .refused(.wrongWorld) }
        guard facts.handlerNameMatches else { return .refused(.wrongHandler) }
        guard facts.isMainFrame else { return .refused(.subframe) }
        guard facts.origin == expected.origin else { return .refused(.wrongOrigin) }
        guard facts.frameLocation == expected, facts.currentLocation == expected
        else { return .refused(.wrongLocation) }
        // One matching native envelope consumes the arm even if its body is malformed.
        activeArm = nil
        let value = body()
        guard case .ready(let stillReady) = phase, stillReady === document,
              activeArm == nil, mostRecentArm === arm
        else { return .refused(.staleArm) }
        guard let sentinel = value as? String, sentinel == "studio-native-provenance-probe-v1"
        else { return .refused(.invalidBody) }
        return .unavailable
    }
}
