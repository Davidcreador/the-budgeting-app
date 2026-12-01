// Entry module: platform Layers only (router, backend choice, install prompt).
// Pages provide their own query/command Layers (Component.provide).
import "./styles/fonts.css"
import "./styles/tokens.css"
import "./styles/base.css"
import "./styles/components.css"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import { App, appProps } from "./App.ts"
import { backendLayer, chooseBackend } from "./backend/select.ts"
import { captureInstallPrompt, InstallPrompt } from "./pwa/InstallPrompt.ts"
import { registerServiceWorker } from "./pwa/register.ts"
import { AppRoute } from "./routes.ts"

captureInstallPrompt()
registerServiceWorker()

const choice = chooseBackend(import.meta.env, window.location.search)

// One Reactivity instance shared by the Backend (which invalidates) and the query cache (which listens).
const Platform = Layer.mergeAll(
  backendLayer(choice, import.meta.env),
  InstallPrompt.layer,
  BrowserRouter.layerHash({ routes: AppRoute })
).pipe(Layer.provideMerge(Reactivity.layer))

const Main = BrowserHost.mount(App, appProps, document.getElementById("root")!).pipe(Layer.provide(Platform))

Layer.launch(Main).pipe(
  Effect.tapCause((cause) => Effect.logError("Presupuesto failed to start", cause)),
  Effect.runFork
)
