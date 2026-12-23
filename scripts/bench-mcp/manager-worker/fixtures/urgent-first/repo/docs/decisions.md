# Decisions

- A ticket that waits for the customer (`waitingOn: 'customer'`) never goes ahead of one that waits for us, urgent or not.
- The board counts real hours. Nothing about urgency belongs in `src/waiting.js`.
