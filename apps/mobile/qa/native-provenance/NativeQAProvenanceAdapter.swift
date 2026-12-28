#if !DEBUG || !STUDIO_NATIVE_PROVENANCE_QA
#error("Native provenance adapter is permitted only in the isolated debug QA target.")
#endif

import Foundation
import UIKit
import WebKit
import Capacitor

/// Private to the native QA driver. No web-facing command or product registration.
@MainActor struct NativeQAProbeInvocation {
    let handlerName: String
    let contentWorld: WKContentWorld
}

/// Disconnected adapter sketch for the actual pinned CAPBridgeViewController-created WKWebView.
/// The QA driver must forward all actual native lifecycle callbacks before this may be exercised.
/// No navigation-delegate replacement is installed here, no eval is performed, and no sink exists.
@MainActor final class NativeQAProvenanceAdapter {
    private struct Registration {
        let handlerName: String
        let worldName: String
        let world: WKContentWorld
        let contentController: WKUserContentController
        let handler: NativeQAReplyHandler
        let arm: NativeProbeArm
    }

    private weak var controller: CAPBridgeViewController?
    private weak var webView: WKWebView?
    private weak var window: UIWindow?
    private weak var scene: UIWindowScene?
    private let gate: NativeProbeGate
    private let expected: NativeProbeLocation
    private let bundlePublicPath: String
    private var registration: Registration?

    /// Intended source boundary: the isolated QA controller's capacitorDidLoad hook, after the
    /// pinned SDK sets bridge/webView. Scene/window are the actual native QA SceneDelegate objects.
    /// No owner/URL/identity values come from a script.
    init?(controller: CAPBridgeViewController, window: UIWindow, scene: UIWindowScene) {
        guard let bridge = controller.bridge,
              let webView = controller.webView,
              bridge.webView === webView,
              bridge.viewController === controller,
              window.windowScene === scene,
              let bundlePublic = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true),
              bridge.config.appLocation.standardizedFileURL.path == bundlePublic.standardizedFileURL.path,
              bridge.config.allowedNavigationHostnames.isEmpty,
              let expected = NativeProbeLocation.expected(localURL: bridge.config.localURL,
                                                           serverURL: bridge.config.serverURL,
                                                           startURL: bridge.config.appStartServerURL)
        else { return nil }
        self.controller = controller
        self.webView = webView
        self.window = window
        self.scene = scene
        self.expected = expected
        self.bundlePublicPath = bundlePublic.standardizedFileURL.path
        self.gate = NativeProbeGate(expected: expected)
    }

    private func ownerCurrent() -> Bool {
        guard let controller, let webView, let window, let scene,
              let bridge = controller.bridge,
              bridge.webView === webView, bridge.viewController === controller,
              controller.webView === webView, controller.viewIfLoaded === webView,
              window.rootViewController === controller,
              window.windowScene === scene, webView.window === window,
              !window.isHidden, scene.activationState == .foregroundActive,
              UIApplication.shared.applicationState == .active,
              !webView.isLoading,
              bridge.config.appLocation.standardizedFileURL.path == bundlePublicPath,
              bridge.config.allowedNavigationHostnames.isEmpty,
              NativeProbeLocation.expected(localURL: bridge.config.localURL,
                                           serverURL: bridge.config.serverURL,
                                           startURL: bridge.config.appStartServerURL) == expected
        else { return false }
        return NativeProbeLocation(url: webView.url) == expected
    }

    /// Only remove our per-arm handler. Never replace/remove the SDK's bridge or other handlers.
    private func unregister() {
        if let old = registration {
            registration = nil
            old.contentController.removeScriptMessageHandler(forName: old.handlerName, contentWorld: old.world)
        }
        gate.disarm()
    }

    func invalidate() {
        unregister()
        gate.invalidate()
    }

    /// Forward from the real navigation delegate before any main-frame/potential-new-window
    /// policy decision. If canceled, stay disarmed; require another full observed navigation.
    func willDecideMainNavigation(in _: WKWebView) {
        // A foreign or uncertain navigation observation is also reason to disarm, never to arm.
        invalidate()
    }

    func beganNavigation(in view: WKWebView, navigation: WKNavigation?) {
        invalidate()
        guard view === webView else { return }
        gate.beganNavigation(navigation)
    }

    func committedNavigation(in view: WKWebView, navigation: WKNavigation?) {
        guard view === webView else { invalidate(); return }
        unregister()
        gate.committedNavigation(navigation, location: NativeProbeLocation(url: view.url))
    }

    func finishedNavigation(in view: WKWebView, navigation: WKNavigation?) {
        guard view === webView else { invalidate(); return }
        unregister()
        gate.finishedNavigation(navigation, location: NativeProbeLocation(url: view.url))
    }

    /// Forward every provisional/committed failure, redirect, web content process loss, scene
    /// resignation/background/disconnect and owner/controller replacement to invalidate().
    /// Foregrounding never restores a prior visit. A fresh full native navigation is required.

    /// Only a deliberate native QA UI action can request this. The returned descriptor is for
    /// the native test driver, never a renderer token or API. No script is evaluated here.
    func armForNativeQAGesture() -> NativeQAProbeInvocation? {
        unregister()
        guard let webView,
              let arm = gate.armForNativeGesture(ownerCurrent: ownerCurrent(), location: NativeProbeLocation(url: webView.url))
        else { return nil }
        let unique = UUID().uuidString
        let handlerName = "studioQAProbe-" + unique
        let worldName = "studio.native.qa." + unique
        let world = WKContentWorld.world(name: worldName)
        let contentController = webView.configuration.userContentController
        let handler = NativeQAReplyHandler(adapter: self, arm: arm)
        registration = Registration(handlerName: handlerName, worldName: worldName, world: world,
                                    contentController: contentController, handler: handler, arm: arm)
        contentController.addScriptMessageHandler(handler, contentWorld: world, name: handlerName)
        return NativeQAProbeInvocation(handlerName: handlerName, contentWorld: world)
    }

    /// Old queued messages retain their old handler/arm identity and cannot target a new visit,
    /// even if the committed URL has changed away and back to the identical string.
    fileprivate func receive(handler: NativeQAReplyHandler, arm: NativeProbeArm,
                             contentController: WKUserContentController, message: WKScriptMessage) -> String {
        guard let active = registration, let webView,
              active.handler === handler, active.arm === arm,
              gate.isArmed(arm)
        else { return "refused" }
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        let facts = NativeProbeFacts(
            ownerCurrent: ownerCurrent(),
            messageWebViewMatches: message.webView === webView,
            frameWebViewMatches: frame.webView === webView,
            contentControllerMatches: contentController === active.contentController &&
                webView.configuration.userContentController === active.contentController,
            contentWorldMatches: message.world.name == active.worldName,
            handlerNameMatches: message.name == active.handlerName,
            isMainFrame: frame.isMainFrame,
            origin: NativeProbeOrigin(scheme: origin.`protocol`, host: origin.host, port: origin.port),
            frameLocation: NativeProbeLocation(url: frame.request.url),
            currentLocation: NativeProbeLocation(url: webView.url)
        )
        let verdict = gate.receive(arm: arm, facts: facts, body: { message.body })
        if registration?.arm === arm, registration?.handler === handler, !gate.isArmed(arm) {
            unregister()
        }
        return verdict.replyStatus
    }

    /// Required native QA teardown; a weak handler cannot keep this adapter or scene alive.
    func shutdown() {
        invalidate()
    }
}

@MainActor fileprivate final class NativeQAReplyHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var adapter: NativeQAProvenanceAdapter?
    private let arm: NativeProbeArm

    init(adapter: NativeQAProvenanceAdapter, arm: NativeProbeArm) {
        self.adapter = adapter
        self.arm = arm
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let status = adapter?.receive(handler: self, arm: arm,
                                      contentController: userContentController, message: message) ?? "refused"
        // Exactly one finite reply. Never return payload, native objects, URL, path or capability.
        replyHandler(["status": status], nil)
    }
}
