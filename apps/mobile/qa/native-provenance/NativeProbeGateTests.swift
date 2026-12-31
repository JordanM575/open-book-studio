#if !DEBUG || !STUDIO_NATIVE_PROVENANCE_QA
#error("Native provenance tests must never compile into the shipping target.")
#endif

import Foundation
import XCTest

// Compile NativeProbeGate.swift directly into this isolated QA test target. Do not import the app.
private let localURL = URL(string: "capacitor://localhost")!
private let rootLocation = NativeProbeLocation(url: localURL)!
private let goodOrigin = rootLocation.origin
private let sentinel = "studio-native-provenance-probe-v1"

private func facts(ownerCurrent: Bool = true, messageWebViewMatches: Bool = true,
                   frameWebViewMatches: Bool = true, contentControllerMatches: Bool = true,
                   contentWorldMatches: Bool = true, handlerNameMatches: Bool = true,
                   isMainFrame: Bool = true, origin: NativeProbeOrigin = goodOrigin,
                   frameLocation: NativeProbeLocation? = rootLocation,
                   currentLocation: NativeProbeLocation? = rootLocation) -> NativeProbeFacts {
    NativeProbeFacts(ownerCurrent: ownerCurrent, messageWebViewMatches: messageWebViewMatches,
                     frameWebViewMatches: frameWebViewMatches, contentControllerMatches: contentControllerMatches,
                     contentWorldMatches: contentWorldMatches, handlerNameMatches: handlerNameMatches,
                     isMainFrame: isMainFrame, origin: origin, frameLocation: frameLocation,
                     currentLocation: currentLocation)
}

@MainActor private func finished(_ gate: NativeProbeGate, navigation: AnyObject) {
    gate.beganNavigation(navigation)
    gate.committedNavigation(navigation, location: rootLocation)
    gate.finishedNavigation(navigation, location: rootLocation)
}

@MainActor private func readyGate() -> NativeProbeGate {
    let gate = NativeProbeGate(expected: rootLocation)
    finished(gate, navigation: NSObject())
    return gate
}

final class NativeProbeGateTests: XCTestCase {
    func testExactNativeConfigurationAndRejectAlternates() {
        XCTAssertEqual(NativeProbeLocation.expected(localURL: localURL, serverURL: localURL, startURL: localURL), rootLocation)
        XCTAssertEqual(NativeProbeLocation(url: URL(string: "capacitor://localhost/")), rootLocation)
        let index = URL(string: "capacitor://localhost/index.html")!
        XCTAssertEqual(NativeProbeLocation.expected(localURL: localURL, serverURL: localURL, startURL: index)?.path, "/index.html")
        for other in [
            "https://localhost", "capacitor://other", "capacitor://localhost:0",
            "capacitor://localhost:8080", "capacitor://user@localhost",
            "capacitor://localhost/?x=1", "capacitor://localhost/#x",
            "capacitor://localhost/%69ndex.html", "capacitor://localhost/other",
            "file:///synthetic/index.html", "about:blank"
        ] {
            XCTAssertNil(NativeProbeLocation(url: URL(string: other)))
        }
        XCTAssertNil(NativeProbeLocation.expected(localURL: localURL,
                                                   serverURL: URL(string: "https://example.test")!,
                                                   startURL: localURL))
        XCTAssertNil(NativeProbeLocation.expected(localURL: index, serverURL: index, startURL: index))
    }

    func testCannotArmWithoutMatchingCompletedNativeNavigation() async {
        await MainActor.run {
            let gate = NativeProbeGate(expected: rootLocation)
            let first = NSObject()
            let other = NSObject()
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            gate.beganNavigation(first)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            gate.beganNavigation(first)
            gate.committedNavigation(first, location: rootLocation)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            gate.beganNavigation(first)
            gate.committedNavigation(first, location: rootLocation)
            gate.finishedNavigation(other, location: rootLocation)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            gate.beganNavigation(first)
            gate.finishedNavigation(first, location: rootLocation)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            finished(gate, navigation: other)
            XCTAssertNotNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
        }
    }

    func testValidNativeEnvelopeOnlyReturnsUnavailableAndIsOneShot() async {
        await MainActor.run {
            let gate = readyGate()
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            var bodyReads = 0
            let first = gate.receive(arm: arm, facts: facts()) { bodyReads += 1; return sentinel }
            XCTAssertEqual(first, .unavailable)
            XCTAssertEqual(first.replyStatus, "unavailable")
            XCTAssertEqual(gate.receive(arm: arm, facts: facts()) { bodyReads += 1; return sentinel }, .refused(.staleArm))
            XCTAssertEqual(bodyReads, 1)
            XCTAssertFalse(gate.isArmed(arm))
        }
    }

    func testWrongNativeEnvelopeNeverReadsBody() async {
        await MainActor.run {
            let gate = readyGate()
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            let otherOrigin = NativeProbeOrigin(scheme: "https", host: "example.test", port: 443)
            let index = NativeProbeLocation(url: URL(string: "capacitor://localhost/index.html"))
            let probes: [(NativeProbeFacts, NativeProbeRefusal)] = [
                (facts(messageWebViewMatches: false), .wrongWebView),
                (facts(frameWebViewMatches: false), .wrongWebView),
                (facts(contentControllerMatches: false), .wrongController),
                (facts(contentWorldMatches: false), .wrongWorld),
                (facts(handlerNameMatches: false), .wrongHandler),
                (facts(isMainFrame: false), .subframe),
                (facts(origin: otherOrigin), .wrongOrigin),
                (facts(origin: NativeProbeOrigin(scheme: "capacitor", host: "localhost", port: 443)), .wrongOrigin),
                (facts(frameLocation: nil), .wrongLocation),
                (facts(frameLocation: index), .wrongLocation),
                (facts(currentLocation: index), .wrongLocation)
            ]
            var bodyReads = 0
            for (value, reason) in probes {
                let result = gate.receive(arm: arm, facts: value) { bodyReads += 1; return sentinel }
                XCTAssertEqual(result, .refused(reason))
                XCTAssertEqual(result.replyStatus, "refused")
            }
            XCTAssertEqual(bodyReads, 0)
            XCTAssertEqual(gate.receive(arm: arm, facts: facts()) { bodyReads += 1; return sentinel }, .unavailable)
            XCTAssertEqual(bodyReads, 1)
        }
    }

    func testNoRendererShapedBodyOrPayloadEchoEvenWithQualifiedEnvelope() async {
        await MainActor.run {
            let gate = readyGate()
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            let value = gate.receive(arm: arm, facts: facts()) { ["mainFrame": true, "origin": "capacitor://localhost"] }
            XCTAssertEqual(value, .refused(.invalidBody))
            XCTAssertEqual(value.replyStatus, "refused")
            XCTAssertFalse(gate.isArmed(arm))
            let again = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            XCTAssertEqual(gate.receive(arm: again, facts: facts()) { "not-the-sentinel" }, .refused(.invalidBody))
        }
    }

    func testNavigationABAOldArmsAndOldCallbacksFailClosed() async {
        await MainActor.run {
            let gate = readyGate()
            let first = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            let middle = NSObject()
            gate.beganNavigation(middle)
            gate.committedNavigation(middle, location: nil)
            let latest = NSObject()
            finished(gate, navigation: latest)
            let second = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            var bodyReads = 0
            XCTAssertEqual(gate.receive(arm: first, facts: facts()) { bodyReads += 1; return sentinel }, .refused(.staleArm))
            XCTAssertEqual(bodyReads, 0)
            XCTAssertTrue(gate.isArmed(second))
            gate.finishedNavigation(middle, location: rootLocation)
            XCTAssertEqual(gate.receive(arm: second, facts: facts()) { bodyReads += 1; return sentinel }, .refused(.staleArm))
            XCTAssertEqual(bodyReads, 0)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
        }
    }

    func testNativeSceneLossInvalidatesWithoutRestoringOnForeground() async {
        await MainActor.run {
            let gate = readyGate()
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            var bodyReads = 0
            XCTAssertEqual(gate.receive(arm: arm, facts: facts(ownerCurrent: false)) { bodyReads += 1; return sentinel },
                           .refused(.inactiveOwner))
            XCTAssertEqual(bodyReads, 0)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            finished(gate, navigation: NSObject())
            XCTAssertNotNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            gate.invalidate()
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
        }
    }

    func testFailedRedirectedTerminatedOrDisconnectedNavigationNeedsAFreshObservedVisit() async {
        await MainActor.run {
            let gate = NativeProbeGate(expected: rootLocation)
            let nav = NSObject()
            gate.beganNavigation(nav)
            gate.invalidate()
            gate.committedNavigation(nav, location: rootLocation)
            gate.finishedNavigation(nav, location: rootLocation)
            XCTAssertNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
            finished(gate, navigation: NSObject())
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            gate.invalidate()
            XCTAssertEqual(gate.receive(arm: arm, facts: facts()) { sentinel }, .refused(.staleArm))
        }
    }

    func testNewGestureSupersedesOldArmWithoutAffectingNewOne() async {
        await MainActor.run {
            let gate = readyGate()
            let old = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            let new = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            XCTAssertEqual(gate.receive(arm: old, facts: facts()) { sentinel }, .refused(.staleArm))
            XCTAssertEqual(gate.receive(arm: new, facts: facts()) { sentinel }, .unavailable)
        }
    }

    func testReentrantSameNavigationIdentityCannotRestoreConsumedVisit() async {
        await MainActor.run {
            let gate = NativeProbeGate(expected: rootLocation)
            let reused = NSObject()
            finished(gate, navigation: reused)
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            XCTAssertEqual(gate.receive(arm: arm, facts: facts()) {
                gate.invalidate()
                finished(gate, navigation: reused)
                return sentinel
            }, .refused(.staleArm))
            let next = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            XCTAssertEqual(gate.receive(arm: next, facts: facts()) { sentinel }, .unavailable)
        }
    }

    func testReentrantNewArmIsNotConsumedByOldEnvelope() async {
        await MainActor.run {
            let gate = readyGate()
            let old = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            var next: NativeProbeArm?
            XCTAssertEqual(gate.receive(arm: old, facts: facts()) {
                next = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)
                return sentinel
            }, .refused(.staleArm))
            XCTAssertNotNil(next)
            XCTAssertTrue(gate.isArmed(next!))
            XCTAssertEqual(gate.receive(arm: next!, facts: facts()) { sentinel }, .unavailable)
        }
    }

    func testReentrantNewArmConsumedBeforeOldBodyReturnsStillRetiresOldArm() async {
        await MainActor.run {
            let gate = readyGate()
            let old = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            XCTAssertEqual(gate.receive(arm: old, facts: facts()) {
                let next = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
                XCTAssertEqual(gate.receive(arm: next, facts: facts()) { sentinel }, .unavailable)
                return sentinel
            }, .refused(.staleArm))
        }
    }

    func testReentrantBodyCannotRestoreOldVisitOrGrantAnything() async {
        await MainActor.run {
            let gate = readyGate()
            let arm = gate.armForNativeGesture(ownerCurrent: true, location: rootLocation)!
            XCTAssertEqual(gate.receive(arm: arm, facts: facts()) {
                finished(gate, navigation: NSObject())
                return sentinel
            }, .refused(.staleArm))
            XCTAssertNotNil(gate.armForNativeGesture(ownerCurrent: true, location: rootLocation))
        }
    }
}
