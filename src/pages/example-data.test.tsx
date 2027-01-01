import { describe, expect, it } from 'vitest'
import { EXAMPLE_INTERVIEW, EXAMPLE_PARTS } from '@/pages/example-data'

/**
 * Where each line of the sample document comes from, in the client's own words. A line with no
 * entry fails, and so does an entry whose words are no longer in an answer.
 */
const SAID: Record<string, string[]> = {
  'Orders for bread and cakes arrive by phone, text and at the counter, and are kept on paper slips.': [
    'Bread and cakes',
    'Phone calls, texts to my own phone, or people ask at the counter. I write each one on a paper slip',
  ],
  'About 30 orders on a weekday and 80 on a Saturday. Slips get lost and orders get written twice.': [
    'About 30 on a weekday and 80 on a Saturday.',
    'A slip falls behind the counter, or Dani and I both write down the same order.',
  ],
  'Customers order online, and there is one list to bake from each morning.': [
    'People order online, and I get one list to bake from each morning.',
  ],
  'Wholesale billing for the two cafes.': ['Wholesale. I bill two cafes for their bread, and that can wait.'],
  'Runs the bakery and takes orders. The only one who sees the monthly takings.': [
    'I write each one on a paper slip',
    'Dani, who works for me',
    'The monthly takings. Those are just for me.',
  ],
  'Works for Rosa and takes orders. Must not see the monthly takings.': [
    'So does Dani, who works for me.',
    'The monthly takings. Those are just for me.',
  ],
  'Order online. Must not see each other’s orders.': ['People order online', 'Customers shouldn’t see each other’s.'],
  'Rosa or Dani writes a slip and pins it to the board.': [
    'I write each one on a paper slip and pin it to a board. So does Dani',
  ],
  'Rosa reads the board and adds up what to bake.': ['Now I read the board and add it all up.'],
  'Customers order online, up to 4 PM the day before.': ['People order online', 'At 4 in the afternoon'],
  'One list each morning of everything to bake.': ['I get one list to bake from each morning'],
  'Stop taking orders at the daily limit: 40 sourdough loaves, 60 on Saturdays.': [
    'or sooner if we’ve reached 60 sourdough loaves',
    '60 on Saturdays, 40 on other days.',
  ],
  'Ask for payment in advance after two uncollected orders.': [
    'If they do it twice, they pay in advance from then on.',
  ],
  'Name and phone number, what they want, how many, pickup day and time. Today on a paper slip.': [
    'A name and phone number, what they want, how many, and the day and time they’ll pick it up.',
  ],
  'About a dozen in all, with prices. Today on the shop’s chalkboard.': [
    'about a dozen in all. They’re on the shop’s chalkboard with their prices.',
  ],
  'The only personal details kept are a customer’s name and phone number.': [
    'A name and phone number',
    'That’s all I need.',
  ],
  'The monthly takings are for Rosa alone.': ['The monthly takings. Those are just for me.'],
  'A text to the customer when an order is taken.': ['Yes, a text to say we have it.'],
  'Rosa and Dani enter phone orders for two weeks.': ['Dani and I put in the phone orders for two weeks.'],
  'Open online ordering once no order has gone missing for a week.': [
    'Once no order has gone missing for a week, let customers in.',
  ],
  'Should customers be able to pay online?': ['I don’t know yet.'],
  'How is an order changed or cancelled?': ['I haven’t worked out how they’d change or cancel it.'],
}

const lines = Object.values(EXAMPLE_PARTS).flat()
const answers = EXAMPLE_INTERVIEW.map(([, answer]) => answer)

describe('the sample document', () => {
  it.each(lines.map((line) => line.text))('says only what the interview does: %s', (text) => {
    expect(SAID[text]).toBeDefined()
    for (const words of SAID[text]!) expect(answers.filter((answer) => answer.includes(words))).not.toEqual([])
  })

  it('has every line listed above', () => {
    expect(lines.map((line) => line.text).sort()).toEqual(Object.keys(SAID).sort())
  })
})

describe('the sample interview', () => {
  it('repeats a number back only once the client has given it', () => {
    const repeated = EXAMPLE_INTERVIEW.flatMap(([question], i) =>
      (question.match(/\d+/g) ?? []).map((number) => ({ number, before: answers.slice(0, i).join(' ') })),
    )
    expect(repeated.map(({ number }) => number)).toEqual(['40', '60'])
    for (const { number, before } of repeated) expect(before).toMatch(new RegExp(`\\b${number} sourdough loaves\\b`))
  })
})
