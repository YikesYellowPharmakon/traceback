# Traceback: your privacy agent keeps watching

## Inspiration

Opting out works on paper. A company replies "marketing emails will stop", and the user moves on. When a sale email shows up three weeks later, there is no record, no proof and no time to follow up. Existing tools generate a first request. Nobody checks whether the answer is kept.

## What it does

Traceback is a private agent that runs in the background on your machine.

You tell it what to keep and what should stop for each company, for example *keep receipts and security notices, stop marketing*. It reads the mail you give it, then:

- **remembers** each company's promise as a cited fact;
- **compares** every later email against that promise and flags a possible conflict with both emails quoted word for word;
- **keeps** service mail out of the way;
- **finds** the company's official privacy contact;
- **drafts** a follow-up for you to approve, and **tracks** the one-month reply window.

You see what happened while you were away and only the decisions that need you.

## How we built it

- A FastAPI and SQLite backend with a background agent loop and five reusable skills.
- A React front end with four screens: Today, Case, Memory and Agent.
- **NVIDIA Nemotron 3 Super on Nebius Token Factory** does the semantic work. It classifies each email against the user's own categories, extracts promises (including confirmed opt-outs), picks the official contact page from **Tavily** results, and writes the follow-up.
- Application code does what must not be guessed. It rejects quotes that are not in the email, decides statuses with a deterministic rule, checks domains, fixes recipients and does the date arithmetic.
- Every cloud call runs under a revocable, budgeted permission and leaves an immutable, hashed audit record. Drafts are never sent automatically.

## Challenges

Our first held-out evaluation dropped to 12/20. The model did not treat "you have been unsubscribed" as a promise, because our prompt only described future promises. We kept that result, fixed the cause on development data, wrote a new sealed held-out set and ran it once.

The final result is 18/20, with zero false accusations. A single direct Nemotron judge scored 17/20 with two false accusations, and keyword rules scored 8/20.

## What we're proud of

- An agent that is useful while you are not looking.
- Being as careful with your data as it asks companies to be.

## What's next

- A read-only connector to one mailbox folder.
- More checks, such as corrected data reappearing.
- A study with real users.
