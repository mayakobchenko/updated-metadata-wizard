# How the Metadata Wizard and the Knowledge Graph exchange metadata

This page answers two questions that curators ask:

1. Does a new submission overwrite what a curator added in the Knowledge Graph (KG)?
2. Is only the first submission written to the KG, or also later ones?

## Short answers

1. **Only the properties that the wizard sends are overwritten, and since the wizard opens with the KG first, a curator's changes come back into the form before they can be overwritten.** Properties the wizard never sends (keywords, how to cite, ethics assessment, version identifier and innovation, full documentation, file repository, behavioural protocols, funding and others) are never touched. See [What a submission writes](#what-a-submission-writes).
2. **There is no automatic synchronisation.** The KG is written when someone presses *Submit* at the end of the wizard, with that person's own EBRAINS login, and every submission writes again: the first one creates the instances, later ones find them by their KG id and update them. Nothing watches the draft, the Zammad ticket or the KG.

## How the form is filled when the wizard opens

The wizard can combine three sources:

| Source | What it is |
|---|---|
| The Nettskjema answer | what the data provider first submitted (through the Zammad ticket) |
| The draft | the JSON file the wizard saves in the Collab drive; the data provider and the wizard save it automatically |
| The Knowledge Graph | everything that is in the collab space of the dataset version: the dataset version, its dataset, persons, subjects with their states, subject groups, tissue samples and collections |

The default choice, **"The Knowledge Graph first, plus what is only in the draft"**, works like this:

- **The KG wins where it has a value.** A curator may have corrected a title, a technique or a subject's age after the first submission; the draft or the Nettskjema answer does not overwrite that.
- **What the KG does not have is kept.** Fields that are empty in the KG are filled from the draft or the Nettskjema answer (for example e-mail addresses and affiliations of people, which the KG does not hold in a form the wizard can read back).
- **Lists of plain values** (techniques, data types, ...) are taken from the KG when the KG has any.
- **Entries** (authors, other contributors, subjects, states, groups, tissue samples, collections) are matched with their KG instance. An entry that is only in the draft stays in the form and is created in the KG at the next submission. An entry that is only in the KG is added to the form.
- **The draft is updated.** When the KG changed anything in the form, the automatic saving writes the result to the draft in the Collab drive.

The other two choices are *the draft only* (you see what it contains first) and *the Knowledge Graph only*.

## How entries are tracked: the KG id

Every entry that exists in the KG carries the id of its KG instance, `kgId` (the `@id`, `https://kg.ebrains.eu/api/instances/<uuid>`). It is stored in the form and therefore in the draft file. It is kept for:

- subjects and their states (time points), subject groups, tissue samples and tissue sample collections,
- persons: the authors, the data custodian and the other contributors.

Matching works in this order: by `kgId`; otherwise by name (persons: ORCID, then name) or by the subject / sample ID; two entries that carry different `kgId`s are never treated as the same entry. An entry matched by name gets the `kgId` of the KG instance, so the draft tracks it from then on, also when its name changes later.

At submission the wizard writes an entry that has a `kgId` to that instance (after checking that the instance still exists, has the expected type and is in the dataset's collab space). An entry without `kgId` is first looked up by its label (persons: by ORCID and name) and created only if nothing is found. After a submission the ids of everything that was written are put back into the form, so a second submission from the same form updates the same instances. A `kgId` whose instance is gone is not recreated: the entry is reported as failed, and a person with such a `kgId` is looked up by name instead.

## What a submission writes

A KG `PATCH` replaces each property it is sent and leaves the properties it is not sent unchanged. The wizard sends a property only when the form has a value for it; a cleared field is not sent, so the KG keeps the old value.

- **Dataset version:** full name, short name, home page, support channels, licence, accessibility and release date (with an embargo), data types, experimental approaches, techniques, preparation designs, study targets, copyright, related publications, other contributions, and the list of studied specimens.
- **Dataset:** full name, short name, description, authors, custodian.
- **Subjects, states, groups, samples, collections:** the properties of the form's entry. The `internalIdentifier` of an existing instance is not changed (a new instance gets the lookup label as `internalIdentifier`).
- **Persons, organisations, DOIs, ORCIDs:** found or created. An existing person is linked, not changed (an ORCID that the person lacks is added).

A list property is replaced as a whole list. If a curator adds a technique in the KG and the form that is submitted does not contain it, it is removed. Opening the wizard with the KG first avoids this, because the form then already contains the technique.

A state that the form no longer lists is unlinked from its subject, not deleted; the submission result lists what was unlinked. A curator deletes such instances in the KG.

## Known limits

- A specimen that was removed in the form and unlinked from the dataset version is loaded again the next time the KG is read, because the wizard reads every subject and tissue sample of the collab space.
- A cleared field is not removed in the KG. A value that has to be removed is removed in the KG by a curator.
- A draft carries the `kgId`s of the dataset it was made for. If it is imported into another dataset, those entries are refused at submission (they are in another collab space).
- The properties the wizard does not read back from the KG are funding, CRediT roles, and the e-mail addresses and affiliations of persons.
- The first state of a subject keeps the `descendedFrom` and `relativeTimeIndication` it had in the KG.
- This page describes what the code does. It relies on the KG `PATCH` behaviour described above, which the wizard's tests simulate and the KG documentation does not state explicitly.

## Glossary

- **`internalIdentifier`**: a property of a subject, state, group, sample or collection that holds the identifier used in the dataset's own files (for example `m110`). A curator may set it to what appears in the file names. It is not the same as the **`lookupLabel`**, the label the wizard builds to find an instance (for example `m110` or `m110_state1`).
- **`kgId`**: the `@id` of the KG instance an entry in the form was loaded from or written to.
- **Collab space**: the private KG space of a dataset version, `collab-d-<uuid>`.
