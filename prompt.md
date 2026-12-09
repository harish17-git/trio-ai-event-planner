TRIO — APP BUILD PROMPTS
========================

Note:
This file is a reconstructed prompt set based on the TRIO app requirements and development decisions. It is not a verbatim export of every prompt used during development.

PROMPT 1 — BUILD THE CORE APP
-----------------------------
Build a polished, functional web application named TRIO: an AI-assisted event planning and coordination tool.

The app should help event organizers create practical event plans with schedules, budgets, logistics, constraints, and alternatives. Keep the interface simple, modern, professional, and easy to use. Avoid clutter, excessive cards, and unnecessary decoration.

Preserve clear navigation between:
- Event Brief
- Event Plan
- Event Rescue
- Live AI
- Demo Mode

Use the information entered in the Event Brief as the source of truth for planning. Make the experience usable for real event organizers and handlers, not just a static showcase.

PROMPT 2 — EVENT BRIEF AND PLAN
------------------------------
Create an Event Brief form that captures the event details and planning constraints, including event date, location, duration, attendees, budget, venue, and required activities.

Generate an event plan that includes:
- A chronological schedule with start and end times
- Activity durations
- Setup, transition, and buffer time
- Budget allocation and total
- Logistics and resource considerations
- Constraints and potential conflicts
- Practical alternatives where needed

Respect fixed-time activities, event end times, curfews, and other hard constraints. Do not silently change user-entered fixed times to make a plan fit.

PROMPT 3 — CONSTRAINT CHECKING AND AUDIT
----------------------------------------
Validate the plan against the entered constraints. Check schedule overlaps, transition buffers, event boundaries, curfew, and budget totals.

When a user edits an activity or its duration, recalculate the affected schedule and update the audit results. Clearly identify the exact conflict and its impact. When an edit resolves a conflict, clear the corresponding warning.

Do not show a successful validation state when a hard constraint is violated. Make warnings understandable and actionable.

PROMPT 4 — EVENT RESCUE AND ALTERNATIVES
----------------------------------------
Create an Event Rescue workflow for handling disruptions such as delays, resource problems, or schedule changes.

Suggest practical recovery options that preserve hard constraints wherever possible. Explain the trade-offs of each option and show how the proposed change affects the schedule, budget, and logistics.

Do not claim that a recovery option has been applied unless the user confirms it or the app actually applies it.

PROMPT 5 — OPTIONAL WEATHER-AWARE PLANNING
-----------------------------------------
Weather-aware planning must be optional, not automatically imposed on every event.

If the organizer does not enable weather planning, generate the normal event plan without weather assumptions or weather-driven changes.

If the organizer chooses weather planning, allow a forecast for the event date and location or a clearly labeled manual weather scenario. Pass the selected structured weather information into the planning and review flow.

Use weather only when enabled. Explain relevant impacts and suggest suitable arrangements or alternatives. Clearly distinguish live forecast data from a manually selected scenario. Do not invent forecast values or imply that a forecast was fetched when it was not.

PROMPT 6 — DEMO MODE
--------------------
Provide a Demo Mode that demonstrates the app deterministically using fixed sample event data and repeatable outputs.

Demo Mode must be clearly labeled as deterministic demo output. It must not claim to be live Gemini output, live forecast data, or a real-time AI operation when it is not. Keep demo behavior separate from live AI functionality.

PROMPT 7 — LIVE AI AND TRANSPARENCY
----------------------------------
For Live AI features, use the configured AI service only where available and clearly indicate when a request is being processed or when it fails.

Do not fabricate successful API calls, external data, or generated results. Provide clear fallback or error states when the service is unavailable.

PROMPT 8 — FINAL VALIDATION AND POLISH
-------------------------------------
Review the entire TRIO application against the requirements above.

Check that:
1. Navigation and all primary sections work.
2. Event Brief inputs are used by the planning flow.
3. Schedule times, durations, buffers, and fixed activities are handled consistently.
4. Budget totals and hard constraints are validated.
5. Editing an activity updates the audit correctly.
6. Event Rescue options explain their trade-offs.
7. Weather planning is optional and only affects the plan when enabled.
8. Demo Mode is deterministic and honestly labeled.
9. Live AI and external data are not falsely represented.
10. The interface remains simple, professional, responsive, and free of unnecessary clutter.

Fix broken interactions and inconsistent behavior without removing existing working features or changing the app's overall layout unnecessarily.
