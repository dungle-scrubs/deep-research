# Keep the document grouping rule with each run

Accepted 2026-12-12.

Two links can lead to one page. New runs store `final-url-v1` so successful
fetches with the same normalized destination count once. Runs without this
marker keep their submitted-URL rule because changing it on resume could
invalidate a previously accepted report.
