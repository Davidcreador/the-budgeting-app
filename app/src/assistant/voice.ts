// Speaking with the assistant, with what the browser already has (the Web Speech API):
// SpeechRecognition turns what the person says into text, speechSynthesis reads the answer.
// No audio leaves the app through this code; the browser's own speech service does the work
// (on most phones that service is the phone maker's, online). Not every browser has
// recognition: `voiceSupport` says what there is.
import { Effect, Queue, Stream } from "effect"

export type Heard =
  /** What has been understood so far, while the person is still talking. */
  | { readonly kind: "interim"; readonly text: string }
  /** The person stopped talking: this is what they said. */
  | { readonly kind: "final"; readonly text: string }
  /** Listening stopped with nothing said: silence, no permission, or a failure. */
  | { readonly kind: "ended"; readonly reason: "silence" | "denied" | "failed" }

interface RecognitionResult {
  readonly [index: number]: { readonly transcript: string } | undefined
}
interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { readonly results: ArrayLike<RecognitionResult> }) => void) | null
  onerror: ((event: { readonly error?: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

const recognitionClass = (): (new() => Recognition) | undefined => {
  const g = globalThis as { SpeechRecognition?: new() => Recognition; webkitSpeechRecognition?: new() => Recognition }
  return g.SpeechRecognition ?? g.webkitSpeechRecognition
}

export const voiceSupport = (): { readonly listen: boolean; readonly speak: boolean } => ({
  listen: typeof recognitionClass() === "function",
  speak: typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance === "function"
})

const LANGUAGE = "es-CR"
/** Some browsers never say "that was all": after this long without a new word, it was. */
const QUIET_MS = 1800

/** One turn of listening: interim texts, then one "final" or one "ended". Ends when the stream is closed. */
export const listen: Stream.Stream<Heard> = Stream.callback<Heard>(Effect.fnUntraced(function*(queue) {
  const Class = recognitionClass()
  if (Class === undefined) return Queue.offerUnsafe(queue, { kind: "ended", reason: "failed" })
  let text = ""
  let error: string | undefined
  let over = false
  let quiet: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (over) return
    over = true
    clearTimeout(quiet)
    Queue.offerUnsafe(
      queue,
      text !== ""
        ? { kind: "final", text }
        : { kind: "ended", reason: error === "not-allowed" || error === "service-not-allowed" ? "denied" : error === undefined || error === "no-speech" || error === "aborted" ? "silence" : "failed" }
    )
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const recognition = new Class()
      recognition.lang = LANGUAGE
      recognition.continuous = false
      recognition.interimResults = true
      recognition.onresult = (event) => {
        text = Array.from(event.results).map((r) => r[0]?.transcript ?? "").join(" ").replace(/\s+/g, " ").trim()
        if (text !== "") Queue.offerUnsafe(queue, { kind: "interim", text })
        clearTimeout(quiet)
        quiet = setTimeout(() => recognition.stop(), QUIET_MS)
      }
      recognition.onerror = (event) => {
        error = event.error ?? "unknown"
      }
      recognition.onend = finish
      try {
        recognition.start()
      } catch {
        error = "unknown"
        finish()
      }
      return recognition
    }),
    (recognition) =>
      Effect.sync(() => {
        over = true
        clearTimeout(quiet)
        recognition.onresult = recognition.onerror = recognition.onend = null
        try {
          recognition.abort()
        } catch {
          // Already stopped.
        }
      })
  )
}))

/** The answer as it should be read aloud: no markdown marks, amounts said as amounts. */
export const speakable = (text: string): string =>
  text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/^#+\s*/gm, "")
    .replace(/[«»`_]/g, "")
    // "₡25.000" is twenty-five thousand colones, not "twenty-five point zero".
    .replace(/₡\s?(\d{1,3}(?:\.\d{3})+|\d+)/g, (_, n: string) => `${n.replace(/\./g, "")} colones`)
    .replace(/(?:US)?\$\s?(\d+(?:[.,]\d+)?)/g, (_, n: string) => `${n.replace(",", ".")} dólares`)
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/([.:;!?])\s*\./g, "$1")
    .replace(/\s+/g, " ")
    .trim()

/** Pieces short enough for every browser's speech engine (some cut a long text off). */
export const sentences = (text: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const piece of text.split(/(?<=[.!?…])\s+/)) {
    const last = out[out.length - 1]
    if (last !== undefined && last.length + piece.length < 180) out[out.length - 1] = `${last} ${piece}`
    else if (piece.trim() !== "") out.push(piece.trim())
  }
  return out
}

const spanishVoice = (): SpeechSynthesisVoice | undefined => {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("es"))
  const order = ["es-cr", "es-mx", "es-us", "es-419", "es-co", "es"]
  const rank = (v: SpeechSynthesisVoice) => {
    const i = order.findIndex((o) => v.lang.toLowerCase().replace("_", "-").startsWith(o))
    return i === -1 ? order.length : i
  }
  return [...voices].sort((a, b) => rank(a) - rank(b))[0]
}

/** Reads the text aloud; done when it finished, was stopped, or could not be read. */
export const speak = (text: string): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const pieces = sentences(speakable(text))
    if (!voiceSupport().speak || pieces.length === 0) return resume(Effect.void)
    let over = false
    const done = () => {
      if (over) return
      over = true
      resume(Effect.void)
    }
    const voice = spanishVoice()
    speechSynthesis.cancel()
    pieces.forEach((piece, i) => {
      const utterance = new SpeechSynthesisUtterance(piece)
      utterance.lang = voice?.lang ?? "es-MX"
      if (voice !== undefined) utterance.voice = voice
      utterance.onerror = done
      if (i === pieces.length - 1) utterance.onend = done
      speechSynthesis.speak(utterance)
    })
    return Effect.sync(() => {
      over = true
      speechSynthesis.cancel()
    })
  })

export const stopSpeaking = Effect.sync(() => {
  if (voiceSupport().speak) speechSynthesis.cancel()
})

/**
 * Phones only let a page talk after a tap. Called from the tap that starts the voice mode,
 * so the answers that come later (not from a tap) are allowed to sound.
 */
export const unlockSpeech = (): void => {
  if (!voiceSupport().speak) return
  try {
    const silent = new SpeechSynthesisUtterance(" ")
    silent.volume = 0
    speechSynthesis.speak(silent)
  } catch {
    // Nothing to unlock.
  }
}

const plain = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()

const YES = /^(si|claro|dale|de acuerdo|ok|okay|okey|apruebo|apruebe|apruebelo|aprobar|aprobado|hagale|hagalo|hazlo|adelante|correcto|perfecto|esta bien)( |$)/
const NO = /^(no|rechazo|rechace|rechacelo|rechazar|cancele|cancelelo|cancelar|mejor no|todavia no)( |$)/

/** A spoken answer to "¿Lo aprueba?": only a short, plain yes or no counts; anything else is a new message. */
export const spokenDecision = (text: string): "approve" | "reject" | null => {
  const said = plain(text)
  if (said === "" || said.split(" ").length > 5) return null
  return NO.test(said) ? "reject" : YES.test(said) ? "approve" : null
}
