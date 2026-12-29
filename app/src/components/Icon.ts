import type { Html } from "@effect/ui/html"
import home from "@tabler/icons/outline/home.svg"
import cart from "@tabler/icons/outline/shopping-cart.svg"
import chat from "@tabler/icons/outline/message-dots.svg"
import more from "@tabler/icons/outline/menu-2.svg"
import calendar from "@tabler/icons/outline/calendar-month.svg"
import receipt from "@tabler/icons/outline/receipt.svg"
import history from "@tabler/icons/outline/history.svg"
import settings from "@tabler/icons/outline/adjustments.svg"
import account from "@tabler/icons/outline/user.svg"
import compare from "@tabler/icons/outline/chart-bar.svg"
import trash from "@tabler/icons/outline/trash.svg"
import down from "@tabler/icons/outline/chevron-down.svg"
import check from "@tabler/icons/outline/check.svg"
import meat from "@tabler/icons/outline/meat.svg"
import plant from "@tabler/icons/outline/plant-2.svg"
import bag from "@tabler/icons/outline/shopping-bag.svg"
import mobile from "@tabler/icons/outline/device-mobile.svg"
import water from "@tabler/icons/outline/droplet.svg"
import wifi from "@tabler/icons/outline/wifi.svg"
import energy from "@tabler/icons/outline/bolt.svg"
import car from "@tabler/icons/outline/car.svg"
import savings from "@tabler/icons/outline/pig-money.svg"
import fish from "@tabler/icons/outline/fish.svg"
import copy from "@tabler/icons/outline/copy.svg"
import edit from "@tabler/icons/outline/pencil.svg"
import plus from "@tabler/icons/outline/plus.svg"

const icons = { month: home, super: cart, assistant: chat, more, calendar, receipt, history, settings,
  account, compare, trash, down, check, meat, plant, bag, mobile, water, wifi, energy, car, savings, fish, plus, copy, edit }
export type SymbolName = keyof typeof icons

export const SymbolIcon = <M>(h: Html.H<M>, name: SymbolName) =>
  h.span.class("symbol").attr("aria-hidden", "true").style({ maskImage: `url("${icons[name]}")` })

export const Bird = <M>(h: Html.H<M>) => h.img.class("bird").attr("src", "./ave.png").attr("alt", "")

const categories: ReadonlyArray<readonly [RegExp, SymbolName]> = [
  [/carne|pollo/i, "meat"], [/pescado/i, "fish"], [/feria|frutas|verduras/i, "plant"], [/comida|súper|mercado/i, "bag"],
  [/casa|alquiler/i, "month"], [/celular|^cel\b|teléfono/i, "mobile"], [/agua/i, "water"],
  [/internet|wifi/i, "wifi"], [/luz|electricidad/i, "energy"], [/carro|gasolina/i, "car"], [/ahorro/i, "savings"]
]
export const expenseIcon = (name: string): SymbolName => categories.find(([pattern]) => pattern.test(name))?.[1] ?? "receipt"
