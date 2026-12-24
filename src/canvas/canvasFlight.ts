/**
 * The animated move the canvas is making, shared by everything that moves the
 * view. A command given meanwhile (a second click on Zoom in, a page switch)
 * starts from where the view is going, not from where it happens to be.
 */
import type { Viewport } from "../domain/canvasViewport";

interface Flight {
  destination: Viewport;
  startedAt: number;
}

/** Safety net: past this, a flight whose end was never reported is over. */
const LONGEST_FLIGHT_MS = 1000;

let flight: Flight | null = null;
let lastDepartureAt = 0;

export function startFlight(destination: Viewport): Flight {
  lastDepartureAt = performance.now();
  flight = { destination, startedAt: lastDepartureAt };
  return flight;
}

export function endFlight(ended: Flight) {
  if (flight === ended) flight = null;
}

/** The user took over: the view no longer goes where it was heading. */
export function cancelFlight() {
  flight = null;
}

export function flightDestination(): Viewport | null {
  if (!flight || performance.now() - flight.startedAt > LONGEST_FLIGHT_MS) return null;
  return flight.destination;
}

/** When a command last moved the view, on the clock of `event.timeStamp`. */
export function lastFlightDepartureAt(): number {
  return lastDepartureAt;
}
