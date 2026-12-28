# JMC-79 rejection-only native provenance QA sketch

Status: source-only proposal. Not registered, compiled, linked, executed or part of the shipping app.
This directory is outside the current App Xcode project's explicit source list. Do not add any of
these files to the App target, a production compile condition, or an ordinary Capacitor plugin.
No app build, device run, access to author data, Keychain, library, Files picker, network or provider
is part of this sketch. Even qualified probe messages receive only a fixed `unavailable` status.

## Exact baseline and why this is separate

- Open Book Studio main f85ab84f3a340bbdc0effea4e9f781e6c93e1893, native app
  SceneDelegate.swift f352e1e9592996633ba4ff94d4e879554638862a creates a plain CAPBridgeViewController.
  AppDelegate.swift fec95acae17e22de69075aa1be2f76c3d5030e5a and project.pbxproj
  838e587e54dda8e463385a6d8924e83de628a4c5 contain no QA hook or native owner.
- Pinned Capacitor 8.5.3 upstream 06e3e1984337f836a4c28b2afc92faa977dea315,
  CAPBridgeViewController's final loadView creates its own WebViewDelegationHandler; the configuration
  hook's userContentController is replaced during private WebView preparation. capacitorDidLoad
  runs after actual bridge/webView are assigned, before initial web loading and view hierarchy.
- The ordinary bridge forwards a JavaScript dictionary into its call abstraction, rather than the
  originating WKScriptMessage object. CAPPluginCall does not expose frame/WebView provenance.
  This is a Studio-specific authority gap at that boundary, not an SDK vulnerability claim.
- Platform API sources: WKScriptMessageHandlerWithReply, WKScriptMessage, WKFrameInfo,
  WKContentWorld, WKSecurityOrigin, WKUserContentController. The frame and security-origin objects
  are transient. Content worlds are execution namespaces, not hardware attestations or user consent.

## Compile/test boundary for a later admitted, isolated QA app

1. A separate debug-only QA app/target must pin the same Capacitor SDK and a bundled synthetic local
   public asset. Explicitly compile NativeProbeGate.swift and NativeQAProvenanceAdapter.swift with
   DEBUG and STUDIO_NATIVE_PROVENANCE_QA. Compile NativeProbeGate.swift and NativeProbeGateTests.swift
   into a separate isolated XCTest target with those same conditions. Do not import the shipping app
   into the tests. All three files contain a compile-time refusal outside those conditions.
2. Use a QA-only SceneDelegate/controller composition retaining the actual UIWindowScene, UIWindow
   and CAPBridgeViewController. Construct the adapter from the controller's capacitorDidLoad hook
   with those native objects. The adapter checks actual bridge/WebView, the native config's local
   and server start URLs, exact bundled public path and no configured remote navigation. Missing
   provenance or mismatch refuses; do not widen these checks to get a green fixture.
3. Qualify complete native lifecycle forwarding on the actual pinned SDK without breaking or
   replacing its ordinary delegate behavior. This sketch intentionally does not install a
   delegate proxy. The QA hook must invalidate before main-frame or unknown/new-window navigation
   policy, forward exact began/committed/finished WKNavigation identities, and invalidate on
   redirect, provisional/committed failure, process termination, scene resignation/background/
   disconnect, window/controller/WebView replacement. If any event cannot be reliably observed,
   keep the probe unarmed. The QA driver must forward genuine lifecycle events, never replay a
   completed WKNavigation callback sequence; the pure gate mints a fresh ready-visit identity
   on each valid finish and refuses an old in-flight arm even if callback object identity repeats.
   A generic standalone WKWebView is not pinned-shell qualification.
4. After real, exact local navigation reaches finished in the current foreground active scene,
   an explicit native QA operator gesture may call armForNativeQAGesture. The returned invocation
   is private to that native driver; it must never be exposed as a token or command in page JS.
   Use the native WebKit script evaluation API targeting that exact current main frame and custom
   content world to post only the constant probe sentinel to the new handler name. No user
   credentials/manuscript, no payload logging, no external request. Handler identity and world
   name are fresh per arm; prior queued handlers cannot be accepted by a new arm.
5. Remove only the per-arm handler on consumption, navigation, scene loss and explicit shutdown.
   Do not remove/replace Capacitor's handler. Hold weak host references and verify teardown on
   the isolated actual runtime. Do not automatically rearm on foreground; require a fresh
   complete local navigation and explicit native QA gesture.

Synthetic XCTest cases cover the state predicate and identity races, not WebKit attestation. In the
actual admitted QA target, prove separately: exact valid bundled main frame returns unavailable;
ordinary page-world call gets no route; native test invocation in a same-origin iframe refuses;
wrong WebView/controller/scene or remote/error/invalid origin refuses; missing/unknown frame
provenance refuses; unexpected navigation/failure/redirect/background/process loss invalidates;
delayed old handler after same-URL A-to-B-to-A reload refuses; malformed fixed-sentinel message
consumes the arm and refuses; duplicate reply/old arm cannot execute. Assert no library, file,
credential, picker, provider or intent effects exist, and that the actual SDK bridge retains its
normal behavior. If any supported native callback API, actor isolation or lifecycle hook does not
compile/behave as assumed, HOLD rather than substituting a renderer boolean, origin header, or
ordinary CAPPluginCall. Apple compile/link and actual checks are NOT RUN.

Only JMC-79 rejection evidence is the intended result. JMC-184 selected ordinary LibraryPort,
JMC-54 protected credential binding and JMC-65 Files/Share registration remain separate.
