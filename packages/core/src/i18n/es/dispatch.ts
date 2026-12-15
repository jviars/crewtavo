/**
 * Dispatching a visit to a crew: zone, skill and capacity fit. These lines appear inside the
 * schedule's visit dialog, which the office reads with tú.
 */
import type { Catalog } from "../index";

export default {
  // The crew-fit note in a visit's dialog (features/dispatch/CrewFit.tsx)
  "Outside {crew}'s zone ({names}).": "Fuera de la zona de {crew} ({names}).",
  "Outside {crew}'s zones ({names}).": "Fuera de las zonas de {crew} ({names}).",
  "Nobody on it has {skills}.": "Nadie en la cuadrilla tiene {skills}.",
  "Over {crew}'s day: {used} of {capacity}.": "Supera la jornada de {crew}: {used} de {capacity}.",
  "Over {crew}'s day: {visits} of {capacity}.": "Supera la jornada de {crew}: {visits} de {capacity}.",
  "This crew": "Esta cuadrilla",
  "Fits better:": "Mejores opciones:",
  "Fits:": "Opciones que encajan:",
  "{hours} left": "quedan {hours}",
  "No other crew fits all of it.": "Ninguna otra cuadrilla cumple todo.",
} satisfies Catalog;
