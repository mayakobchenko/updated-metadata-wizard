# How the Metadata Wizard and the Knowledge Graph exchange metadata

This page answers two questions that curators ask:

1. Does a new submission overwrite what a curator added in the Knowledge Graph (KG)?
2. Is only the first submission written to the KG, or also later ones?

## Short answers

1. **Only the properties that the wizard sends are overwritten, and since the wizard opens with the KG first, a curator's changes come back into the form before they can be overwritten.** Properties the wizard never sends (keywords, how to cite, ethics assessment, version identifier and innovation, full documentation, file repository, behavioural protocols, funding and others) are never touched. See [What a submission writes](#what-a-submission-writes).
2. **There is no automatic synchronisation.** The KG is written when someone presses *Submit* at the end of the wizard, with that person's own EBRAINS login, and every submission writes again: the first one creates the instances, later ones find them by their KG id and update them. Nothing watches the draft, the Zammad ticket or the KG.

## How the form is filled when the wizard opens

When the wizard opens for a dataset, it fills the form once, automatically and without asking, from three sources, in this order:

1. **The curation request answer**: what the data provider first submitted (through the Zammad ticket).
2. **The draft**: the JSON file the wizard saves in the Collab drive. It replaces the curation request answer where it has a value.
3. **The Knowledge Graph**: everything that is in the collab space of the dataset version (the dataset version, its dataset, persons, subjects with their states, subject groups, tissue samples and collections). It replaces both where it has a value.

There is no choice to make: the user sees a short note that the form is prefilled, checks it, adds or changes what is missing and submits at the end. Draft files can still be imported by hand with *Import draft*. The loading works like this:

- **The KG wins where it has a value.** A curator may have corrected a title, a technique or a subject's age after the first submission; the draft or the curation request answer does not overwrite that.
- **What the KG does not have is kept.** Fields that are empty in the KG are filled from the draft or the curation request answer (for example e-mail addresses and affiliations of people, which the KG does not hold in a form the wizard can read back).
- **Lists of plain values** (techniques, data types, experimental approaches, preparation designs, study targets, ...) are taken from the KG as a whole when the KG has any. The list of the draft is only used when the KG has none. A technique that is in the draft but not in the KG is therefore not kept; one that a curator added in the KG is.
- **Entries** (authors, other contributors, subjects, states, groups, tissue samples, collections) are matched with their KG instance. An entry that is only in the draft stays in the form and is created in the KG at the next submission. An entry that is only in the KG is added to the form.
- **The draft is updated.** When the KG changed anything in the form, the automatic saving writes the result to the draft in the Collab drive.

If the saved draft cannot be loaded, automatic saving stays paused so that the draft is not overwritten, and the user can try again or discard it. If the KG cannot be read, the form is prefilled from the curation request and the draft only, and the user can try again.

## How entries are tracked: the KG id

Every entry that exists in the KG carries the id of its KG instance, `kgId` (the `@id`, `https://kg.ebrains.eu/api/instances/<uuid>`). It is stored in the form and therefore in the draft file. It is kept for:

- subjects and their states (time points), subject groups, tissue samples and tissue sample collections,
- persons: the authors, the data custodian and the other contributors.

Matching works in this order: by `kgId`; otherwise by name (persons: ORCID, then name) or by the subject / sample ID; two entries that carry different `kgId`s are never treated as the same entry. An entry matched by name gets the `kgId` of the KG instance, so the draft tracks it from then on, also when its name changes later.

At submission the wizard writes an entry that has a `kgId` to that instance (after checking that the instance still exists, has the expected type and is in the dataset's collab space). An entry without `kgId` is first looked up by its label (persons: by ORCID and name) and created only if nothing is found. After a submission the ids of everything that was written are put back into the form, so a second submission from the same form updates the same instances. A `kgId` whose instance is gone is not recreated: the entry is reported as failed, and a person with such a `kgId` is looked up by name instead.

## What a submission writes

A KG `PATCH` replaces each property it is sent and leaves the properties it is not sent unchanged. The wizard sends a property only when the form has a value for it. A field that the person emptied in the form is removed in the KG too (the wizard sends `null` for it, which the KG accepts as "remove this property"), but only when the form was prefilled from the KG without a problem, so that an empty field means "emptied" and not "not loaded".

- **Dataset version:** full name, short name, home page, support channels, licence, accessibility and release date (with an embargo), data types, experimental approaches, techniques, preparation designs, study targets, copyright, related publications, other contributions, and the list of studied specimens.
- **Dataset:** full name, short name, description, authors, custodian.
- **Subjects, states, groups, samples, collections:** the properties of the form's entry. The `studiedState` of a subject lists its states in the form's order. The `internalIdentifier` of an existing instance is not changed (a new instance gets the lookup label as `internalIdentifier`).
- **Persons, organisations, DOIs, ORCIDs:** found or created. An existing person is linked, not changed (an ORCID that the person lacks is added).

A list property is replaced as a whole list. If a curator adds a technique in the KG and the form that is submitted does not contain it, it is removed. Opening the wizard with the KG first avoids this, because the form then already contains the technique.

### What the person removed in the form is deleted in the KG

The form remembers every KG instance it has held, loaded from the KG or written by a submission (`subjectMetadata.kgLoaded`, saved with the draft). When the person removes a subject, a subject group, a tissue sample or a tissue sample collection that was in the KG, or one of their states (time points), the wizard asks for confirmation and, at the next submission, **deletes that instance in the KG**. This covers all eight kinds: subjects, subject states, subject groups, subject group states, tissue samples, tissue sample states, tissue sample collections and tissue sample collection states. Removing an entry deletes its states with it. The subjects of a group and the samples of a collection are listed inside it in the form, so removing the group or the collection removes them from the form too, and they are deleted as well (the confirmation says so). Removing a single subject or sample from a group or collection deletes only that one.

- **Only what the form once held and the person removed is deleted.** A specimen that a curator added in the KG and that the form never held (for example because a draft was loaded without the KG) is never deleted, even when the form does not list it.
- **Removed entries do not come back.** They are not loaded again from the KG while they wait for the submission.
- **Safeguards.** An instance is deleted only if it is a subject, tissue sample, group, collection or one of their states, in the dataset's collab space, was not written again in this submission, and no instance that stays still links to it (for example a tissue sample that is `descendedFrom` the time point, or the next time point of the subject). What something still links to is kept; the submission result lists it with the reason, and the next submission tries again.
- **A removed time point is unlinked from its subject first, and then deleted.** The first time point of a subject is usually still referred to by the second one (`descendedFrom`), so it is kept and reported until that link is gone.
- **The deletion cannot be undone** in the wizard. The confirmation says so; download the draft first if a copy is wanted.

The submission result lists what was deleted, what was kept and why, and what was unlinked.

## What *Submit* also does with the data descriptor

When the Data Descriptor step is complete (summary, methods, usage notes and authors), *Submit* also makes the Word file. It goes to the top folder of the dataset's Collab drive (`data_descriptor_wizard_form.docx`, replaced at every submission; the name differs from `data_descriptor.docx`, so a descriptor that a user or curator uploads is never overwritten) and is attached to the ticket. If the descriptor is not complete, the submission result says that it was not sent.

## Known limits

- **Emptied fields are removed in the KG** for the optional properties of the dataset version (home page, support channels, related publications, other contributions, copyright, embargo) and of the specimens that were loaded from the KG (sex, laterality, age, weight, remarks, handedness and similar). Required fields and links are not removed this way. If the prefill from the KG failed or was partial, nothing is removed.
- Specimens removed before this feature existed (they are in the KG, not in the form and not in `kgLoaded`) are not deleted; a curator deletes them in the KG.
- A draft carries the `kgId`s of the dataset it was made for. If it is imported into another dataset, those entries are refused at submission (they are in another collab space).
- The properties the wizard does not read back from the KG are funding, CRediT roles, and the e-mail addresses and affiliations of persons.
- The first state of a subject keeps the `descendedFrom` and `relativeTimeIndication` it had in the KG.
- This page describes what the code does. It relies on the KG `PATCH` behaviour described above, which the wizard's tests simulate and the KG documentation does not state explicitly.

## Glossary

- **`internalIdentifier`**: a property of a subject, state, group, sample or collection that holds the identifier used in the dataset's own files (for example `m110`). A curator may set it to what appears in the file names. It is not the same as the **`lookupLabel`**, the label the wizard builds to find an instance (for example `m110` or `m110_state1`).
- **`kgId`**: the `@id` of the KG instance an entry in the form was loaded from or written to.
- **Collab space**: the private KG space of a dataset version, `collab-d-<uuid>`.
