// Entry module: platform Layers only (router, backend choice, install prompt).
// Pages provide their own query/command Layers (Component.provide).
import "./styles/fonts.css"
import "./styles/tokens.css"
import "./styles/base.css"
import "./styles/components.css"
import "./styles/notes.css"
import "./styles/cordillera.css"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import { App, appProps } from "./App.ts"
import { backendLayer, chooseBackend } from "./backend/select.ts"
import { captureInstallPrompt, InstallPrompt } from "./pwa/InstallPrompt.ts"
import { authRedirectNotice, authRedirectSession, cleanAuthRedirect } from "./pwa/authRedirect.ts"
import { installBackLinks } from "./pwa/back.ts"
import { installSwipeRows } from "./pwa/swipe.ts"
import { registerServiceWorker } from "./pwa/register.ts"
import { AppRoute } from "./routes.ts"

captureInstallPrompt()
installBackLinks()
installSwipeRows()
registerServiceWorker()

const choice = chooseBackend(import.meta.env, window.location.search)
// Before the router reads the address: a failed magic link leaves GoTrue's error in it.
const linkNotice = authRedirectNotice(window.location)
// An invite link carries the session in the address: the Backend signs in with it.
const linkSession = authRedirectSession(window.location)
cleanAuthRedirect()

// One Reactivity instance shared by the Backend (which invalidates) and the query cache (which listens).
const Platform = Layer.mergeAll(
  backendLayer(choice, import.meta.env, linkSession),
  InstallPrompt.layer,
  BrowserRouter.layerHash({ routes: AppRoute })
).pipe(Layer.provideMerge(Reactivity.layer))

const Main = BrowserHost.mount(App, appProps(linkNotice), document.getElementById("root")!).pipe(Layer.provide(Platform))

Layer.launch(Main).pipe(
  Effect.tapCause((cause) => Effect.logError("Presupuesto failed to start", cause)),
  Effect.runFork
)
