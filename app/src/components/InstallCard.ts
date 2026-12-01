// "Instalar en el teléfono" card. Uses the browser's install prompt where it exists
// (beforeinstallprompt: Chrome, Edge, Android); on iPhone/iPad it shows the Safari steps;
// hidden once the app runs installed.
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { InstallPrompt, InstallState } from "../pwa/InstallPrompt.ts"

export const InstallCardMessage = UiSchema.TaggedEnum({
  ChangedInstallState: { state: InstallState },
  ClickedInstall: {},
  CompletedPromptInstall: { accepted: Schema.Boolean },
  ClickedShowSteps: {}
})

export class PromptInstall extends Command.Service<PromptInstall>()("pwa/PromptInstall", {
  success: InstallCardMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const install = yield* InstallPrompt
      return () => Effect.map(install.prompt, (accepted) => InstallCardMessage.CompletedPromptInstall({ accepted }))
    })
  )
}

const InstallCardDef = Html.component({
  name: "InstallCard",
  model: Schema.Struct({
    state: InstallState,
    showSteps: Schema.Boolean,
    prompting: Schema.Boolean
  }),
  message: InstallCardMessage
})

export const InstallCardNoDeps = InstallCardDef.make({
  init: () => ({ state: "unsupported" as const, showSteps: false, prompting: false }),
  update: {
    ChangedInstallState: ($, { state }) => $.evolve({ state }),
    ClickedInstall: ($) =>
      $.model.state === "available"
        ? $.evolve({ prompting: true }).run(PromptInstall.make())
        : $.evolve({ showSteps: true }),
    CompletedPromptInstall: ($) => $.evolve({ prompting: false }),
    ClickedShowSteps: ($) => $.evolve({ showSteps: !$.model.showSteps })
  },
  subscriptions: () => [
    Subscription.make(
      "installState",
      Stream.unwrap(InstallPrompt.useSync((install) => install.state)).pipe(
        Stream.map((state) => InstallCardMessage.ChangedInstallState({ state }))
      )
    )
  ],
  view: (h, model) =>
    h.div.attr("data-install-state", model.state).children(
      model.state !== "installed" && h.section.class("card card--dashed").attr("aria-labelledby", "install-title").attr("data-testid", "install-card")
        .children(
          h.div.class("card__row").children(
            h.span.class("card__grow").children(
              h.span.class("card__title").attr("id", "install-title").children("Instalar en el teléfono"),
              h.span.class("small muted").children("Ábrala desde la pantalla de inicio, como una app.")
            ),
            h.button.class("btn btn--dark").attr("type", "button")
              .attr("aria-expanded", model.state === "available" ? undefined : model.showSteps ? "true" : "false")
              .disabled(model.prompting)
              .on("click", InstallCardMessage.ClickedInstall()).children("Instalar")
          ),
          model.showSteps && model.state !== "available" &&
            h.p.class("small").attr("data-testid", "install-steps").children(
              model.state === "ios"
                ? "En Safari: toque Compartir → Agregar a inicio."
                : "En el menú del navegador, elija \"Instalar app\" o \"Agregar a la pantalla de inicio\". En iPhone: Safari → Compartir → Agregar a inicio."
            )
        )
    )
})

export const InstallCard = InstallCardNoDeps.pipe(Component.provide(PromptInstall.layer))
