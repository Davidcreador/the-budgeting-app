// Spanish text for a BackendError, for the UI.
import type { BackendError } from "./Budget.ts"

export const errorText = (error: BackendError): string => {
  switch (error.reason) {
    case "closed":
      return "Este mes está cerrado. Reábralo para hacer cambios."
    case "conflict":
      return "No se puede deshacer: ese dato cambió otra vez después. Deshaga primero el cambio más reciente."
    case "not_found":
      return "No se encontró. Puede que alguien más lo haya cambiado."
    case "not_allowed":
      return "Su cuenta no tiene acceso a este presupuesto."
    case "invalid":
      return /real amount/.test(error.message)
        ? "El monto real solo se puede poner en un gasto pagado."
        : /duplicate key/.test(error.message)
        ? "Ese mes ya existe."
        : "Los datos no son válidos."
    case "unsupported":
      return "Esto no se puede hacer aquí."
    case "auth":
      return "No se pudo iniciar sesión. Revise el correo o el código."
    case "network":
      return "Sin conexión. Intente de nuevo cuando tenga internet."
    case "unknown":
      return "Algo salió mal. Intente de nuevo."
  }
}
