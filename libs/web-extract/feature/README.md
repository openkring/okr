# web-extract-feature

«Daten extrahieren» on a web address (spec 1.230). `WebExtractService.run` calls the Cloud Function `extractWebAddress`,
compares the answer with the stored data, opens the review (`WebExtractReviewModal`) and hands the ticked rows to
`WebExtractSaveService`. Nothing is saved before the user confirms.

Load it only with a dynamic import (`lazyService`), never statically from the address feature.
