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
        : /already repeats/.test(error.message)
        ? "Este gasto ya se repite cada mes."
        : /is deleted/.test(error.message)
        ? "Este gasto está eliminado."
        : /duplicate key/.test(error.message)
        ? "Ese mes ya existe."
        : /trip is finished/.test(error.message)
        ? "Esta compra ya se terminó: ya no se puede cambiar."
        : /shopping list was deleted/.test(error.message)
        ? "Esta lista está eliminada. Restáurela para cambiarla."
        : /already on this list/.test(error.message)
        ? "Ese producto ya está en la lista."
        : /expense was already paid/.test(error.message)
        ? "Ese gasto ya está pagado. Elija otro."
        : /grocery_trips_name_length/.test(error.message)
        ? "El nombre no puede quedar vacío ni pasar de 60 letras."
        : /notes_body_length/.test(error.message)
        ? "La nota no puede quedar vacía ni pasar de 500 caracteres."
        : "Los datos no son válidos."
    case "unsupported":
      return "Esto no se puede hacer aquí."
    case "auth":
      return "No se pudo iniciar sesión. Revise el correo o el código."
    case "expired":
      return "El código no es correcto, o el código o el enlace ya venció o ya se usó. Revise el correo más reciente o pida uno nuevo."
    case "rate_limited":
      return "Se pidieron demasiados correos seguidos. Espere unos minutos y vuelva a intentarlo."
    case "offline":
      return "Sin conexión: está viendo los datos guardados y no se puede guardar nada. No se guardó ningún cambio; inténtelo cuando vuelva la conexión."
    case "network":
      return "Sin conexión. Intente de nuevo cuando tenga internet."
    case "unavailable":
      return "El asistente todavía no está conectado en esta cuenta."
    case "limit":
      return "El asistente llegó al límite de gasto de este mes. Puede subir el límite en los ajustes del asistente."
    case "unknown":
      return "Algo salió mal. Intente de nuevo."
  }
}

/** Why "Deshacer" / "Restaurar" was refused, in Spanish, shown next to the entry. */
export const undoErrorText = (error: BackendError): string => {
  switch (error.reason) {
    case "closed":
      return "No se puede deshacer: el mes está cerrado. Reábralo primero."
    case "invalid":
      return /trip is finished/.test(error.message)
        ? "No se puede deshacer: la compra ya se terminó."
        : errorText(error)
    case "conflict":
      return /not deleted/.test(error.message)
        ? "Ya estaba restaurado."
        : /already deleted/.test(error.message)
        ? "Ya estaba eliminado."
        : /already inactive/.test(error.message)
        ? "Ese gasto base ya estaba desactivado."
        : "No se puede deshacer: ese dato cambió otra vez después. Deshaga primero el cambio más reciente."
    case "unsupported":
      return "Este tipo de cambio no se puede deshacer."
    case "not_found":
      return /nothing to undo/.test(error.message)
        ? "Este cambio no tiene nada que deshacer."
        : "No se puede deshacer: el dato ya no existe."
    default:
      return errorText(error)
  }
}
