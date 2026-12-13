/**
 * How a recurring job's schedule is said (packages/core/src/recurrence.ts): its cadence, days,
 * season and number of visits. Months and weekdays stay lowercase as Spanish writes them; the
 * sentence's first letter is capitalized where it is shown. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // Cadences and the patterns RecurrenceEditor can make.
  "Daily": "Todos los días",
  "Every {count} days": "Cada {count} días",
  "Every weekday": "De lunes a viernes",
  "Weekly": "Cada semana",
  "Every {count} weeks": "Cada {count} semanas",
  "Weekly, {days}": "Cada semana: {days}",
  "Every {count} weeks, {days}": "Cada {count} semanas: {days}",
  "Monthly": "Cada mes",
  "Every {count} months": "Cada {count} meses",
  "Monthly, the {day}": "Cada mes: el día {day}",
  "Every {count} months, the {day}": "Cada {count} meses: el día {day}",
  "Monthly, the last day": "Cada mes: el último día",
  "Every {count} months, the last day": "Cada {count} meses: el último día",
  "Monthly, {week} {day}": "Cada mes: el {week} {day}",
  "Every {count} months, {week} {day}": "Cada {count} meses: el {week} {day}",
  "Yearly": "Cada año",
  "Every {count} years": "Cada {count} años",
  "Custom repeat: {rule}": "Repetición personalizada: {rule}",
  "{schedule}, {count} visits": { one: "{schedule}, {count} visita", other: "{schedule}, {count} visitas" },
  "{repeat}, {season}": "{repeat}, {season}",
  "season::{from} to {to}": "de {from} a {to}",


  // The longer description used where a sentence introduces it ("Repeats every week on Tuesday").
  "every day": "todos los días",
  "every {count} days": "cada {count} días",
  "every week": "cada semana",
  "every {count} weeks": "cada {count} semanas",
  "every week on {days}": "cada semana: {days}",
  "every {count} weeks on {days}": "cada {count} semanas: {days}",
  "every month": "cada mes",
  "every {count} months": "cada {count} meses",
  "every month on the {day}": "cada mes: el día {day}",
  "every {count} months on the {day}": "cada {count} meses: el día {day}",
  "every month on the last day": "cada mes: el último día",
  "every {count} months on the last day": "cada {count} meses: el último día",
  "every month on the {week} {day}": "cada mes: el {week} {day}",
  "every {count} months on the {week} {day}": "cada {count} meses: el {week} {day}",
  "every year": "cada año",
  "every {count} years": "cada {count} años",
  "{schedule} for {count} times": "{schedule}, {count} veces",

  // Weekdays.
  "Monday": "lunes",
  "Tuesday": "martes",
  "Wednesday": "miércoles",
  "Thursday": "jueves",
  "Friday": "viernes",
  "Saturday": "sábado",
  "Sunday": "domingo",

  // A weekday's place in the month: always masculine because the día is.
  "ordinal weekday::first": "primer",
  "ordinal weekday::second": "segundo",
  "ordinal weekday::third": "tercer",
  "ordinal weekday::fourth": "cuarto",
  "ordinal weekday::fifth": "quinto",
  "ordinal weekday::last": "último",

  // Months.
  "January": "enero",
  "February": "febrero",
  "March": "marzo",
  "April": "abril",
  "May": "mayo",
  "June": "junio",
  "July": "julio",
  "August": "agosto",
  "September": "septiembre",
  "October": "octubre",
  "November": "noviembre",
  "December": "diciembre",
} satisfies Catalog;
