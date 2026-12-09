---
name: refresh-onboarding
description: Sweep features landed since the last onboarding refresh into the hints, phone tips, lessons, Feature Guide, settings search and help docs. Use when the user asks to update hints, lessons, the feature guide or help, or when the "Covered through" marker in docs/context/onboarding_refresh.md is due.
---

1. Read `docs/context/onboarding_refresh.md`: the surfaces, their rules, the
   **Covered through** sha, and the sweep steps.
2. Check it is due: `git rev-list --count <sha>..HEAD`. Under ~600 and the
   user did not ask → tell the user the count and stop.
3. Run the sweep steps in that doc. Subagents only when the user asks for
   them; a range over ~500 commits splits cleanly across read-only inventory
   agents by commit count.
4. Done when: every inventory row is either covered on the surfaces it earns
   or listed as skipped with a reason, the gates are green, and the
   **Covered through** sha (both places) names the swept head.
5. Report per surface what was added, what was skipped, and that
   `docs/help/` reaches agents only after the next build.
