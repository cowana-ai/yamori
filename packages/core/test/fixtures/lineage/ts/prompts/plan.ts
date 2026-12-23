export const PLAN_SYSTEM = `You plan one picture at a time for a short lesson.
Keep each picture to one idea and never put text in it.`;

export const planInput = (topic: string, rules: string) => `Topic: ${topic}

<rules>
${rules}
</rules>

Plan one picture for each part of the topic.`;
