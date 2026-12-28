# Benchmark: does Morph make the first answer more correct?

**No.** On 24 small data sets, plain Claude Code and Claude Code with Morph gave the same quality of first answer.

| Data sets | Sonnet | Sonnet + Morph | Haiku | Haiku + Morph |
| --- | --- | --- | --- | --- |
| With a trap that Morph looks for | 14 of 14 | 14 of 14 | 13 of 14 | 14 of 14 |
| With a trap that Morph has no rule for | 7 of 7 | 7 of 7 | 7 of 7 | 7 of 7 |
| With no trap | 3 of 3 | 3 of 3 | 3 of 3 | 3 of 3 |
| **All** | **24 of 24** | **24 of 24** | **23 of 24** | **24 of 24** |
| Median time | 42 s | 32 s | 57 s | 40 s |
| Cost of all runs | $3.26 | $4.38 | $0.37 | $0.36 |

The one miss (Haiku, `test-accounts`) counted the orders of staff accounts, and said so. One run apart is not a
difference. So Morph's value is not a better first number: it is what happens to the board after that.

## How it works

Each case in `cases.ts` is an invented business: one or two CSV files, a casual request ("a sales dashboard for
our online coffee shop"), and one headline number. A plain sum or count gives a wrong value in 21 of the 24. The
correct value comes from the generator. Both arms get the same model, files and request, in an empty folder, with
no personal settings, and the shell in Claude Code's sandbox. The Morph arm also has the Morph skill, and "using
morph" in the request; the plain arm is asked for one HTML file. An answer is correct within 0.5%.

```sh
bun bench/run.ts --list                      # the cases, no model call
bun bench/run.ts --model sonnet --jobs 4     # uses your Claude Code login and its limits
```

## Limits

- We wrote the cases, and 14 of them come from Morph's own list of traps.
- The traps are clean: one per data set, in small tables with clear column names. Real data is harder.
- One run per case and arm, on 21 December 2026 with Claude Code 2.1.353. Six Sonnet runs (three per arm) ended
  with no output and were run again. Earlier trial runs, where the permission settings blocked commands in both
  arms, are not in the results.
- The score reads the number in the model's last message, not the pixels of the dashboard.
- It measures the first answer only: no later changes, no new data, no audit in the page.

All replies are in `results/`.
