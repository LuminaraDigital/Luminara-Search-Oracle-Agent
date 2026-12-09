# Asset check eval set (MK-1)

`cases.json` is a frozen set of labelled marketing drafts for `checkAsset()`. Each case has structured segments, an expected status and the rules that must fire. The set holds planted defects for every rule and hard negatives (numbers that come from evidence, plain puffery, platform names, an injection attempt inside evidence text).

- Frozen: `cases.sha256` must match the file. To add cases, append and regenerate the hash. Never edit or remove a case.
- `tests/marketingAssetCheck.test.ts` asserts no planted defect escapes, at most 5% of good drafts are blocked, every rule has a case, and switching any single rule off lets a labelled case escape.
- Current size: 108 cases (22 added after review, all on the test split). The plan target is 120 human-labelled drafts across asset kinds plus a 50-draft production-model run; both are still to do.
