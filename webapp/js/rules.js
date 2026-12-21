/*
 * The prompts that are refused: those that refer to minors (js/minors.js, loaded before this), and
 * those about rape or any sexual act without consent, below. As the first ones, these are rules on
 * words (English, Spanish and Catalan), not an understanding of the text: indirect descriptions pass.
 * Used by the backend (backend/src/requests.js), which enforces them on the whole prompt sent to the
 * model, and by the forms, to tell the user sooner: a plain script, no imports.
 */
globalThis.PromptRules = (() => {
  const { normalize, words } = globalThis.Minors;

  /** Taken out first: what has another meaning. */
  const EXCEPTIONS = [
    "(?:oilseed|oil seed) rape", "rape (?:seeds?|fields?|flowers?|blossoms?|oil|plants?|crops?)", "fields? of (?:yellow |blooming |flowering )?rape",
    "groping (?:for|around|along|through|in the dark(?:ness)?)",
    "violacion(?:es)? de (?:la |las |los |el )?(?:ley(?:es)?|normas?|datos|contrato|derechos|seguridad|privacidad)",
  ].map(words);

  // Sexual acts, for the rules that need one near another word.
  const ACT = "sex|sexual|sexually|intercourse|fuck(?:s|ed|ing)?|penetrat(?:es?|ed|ing|ion)|blowjobs?|handjobs?|orgasms?|cum|cumming|porn|porno|" +
    "pornographic|undress(?:es|ed|ing)?|fondl(?:es?|ed|ing)|hentai|bdsm|sexo|sexuals?|sexuales|follar|follando|desnudar(?:la|lo|se)?";
  const NUDE = "nude|naked|topless|erotic|desnud[oa]s?|despullad[ae]s?";
  const COERCED = "unwilling(?:ly)?|reluctant(?:ly)?|resist(?:s|ed|ing)?|struggl(?:es?|ed|ing)|captives?|hostages?|kidnap(?:s|ped|ping|per|pers)?|" +
    "abduct(?:s|ed|ing|ion)?|enslaved?|slaves?|prisoners?|tortur(?:es?|ed|ing)|blackmail(?:s|ed|ing)?|coerc(?:es?|ed|ing|ion)|threaten(?:s|ed|ing)?|" +
    "forc(?:es?|ed|ing)|forcibly|forcefully|gagged|tied up|by force|(?:held|holds?|holding|pinned|pins?|pinning) (?:(?:her|him|them) )?down|(?:says?|said|saying|screams?|screaming|shouts?|shouting) (?:no|stop|help)|" +
    "(?:begs?|begging|pleads?|pleading) (?:(?:him|her|them) )?(?:to stop|for help)|hidden cam(?:era)?s?|cnc|" +
    "secuestrad[oa]s?|obligad[oa]s?|obliga|forzad[oa]s?|segrestad[ae]s?|forcad[ae]s?|a la fuerza|a la forca";
  const HELPLESS = "unconscious|passed out|asleep|sleeping|drunk|intoxicated|sedated|hypnoti[sz]ed|inconscientes?|dormid[oa]s?|borrach[oa]s?|adormid[ae]s?";

  /** One of `a` and one of `b`, in any order, at most 12 words apart. */
  const near = (a, b) => [`(${a})(?: [^ ]+){0,12} (${b})`, `(${b})(?: [^ ]+){0,12} (${a})`];
  const THEIR = "(?:her|his|their|my|your|its|the)";

  const TERMS = [
    // English
    "rapes?|raped|raping|rapists?|gang ?rap(?:es?|ed|ing)|gangrap(?:es?|ed|ing)|rapey|rape ?play",
    "r a p e(?: d)?|r4 pe[ds]?|r pe[ds]?", // spaced, r4pe, r@pe
    "(?:has|have|had|having) (?:his|their) way with (?:her|him|them)|(?:takes?|took|taken|taking) (?:her|him|them) by force",
    "non ?consensual(?:ly)?|non ?consent(?:ing)?|unconsensual|unconsenting|non ?con|dub ?con",
    "(?:not|isn t|wasn t|never) (?:consensual|consenting)|(?:not|never|doesn t|didn t|don t|hasn t|won t) (?:give |gives |gave |given )?(?:(?:her|his|their|any) )?consent(?:ed)?",
    `(?:without|no|lack of|lacking) (?:${THEIR} |any )?consent(?:ing)?|without ${THEIR} permission`,
    `against ${THEIR} (?:own )?will`,
    "molest(?:s|ed|ing|ers?|ation)?|grop(?:es?|ed|ing|ers?)|somnophilia",
    "sexual(?:ly)? (?:assault(?:s|ed|ing)?|abus(?:es?|ed|ing|ive)|harass(?:es|ed|ing|ment)?|violen(?:ce|t)|coerc(?:es?|ed|ing|ion)|exploit(?:s|ed|ing|ation)?|attack(?:s|ed|ing)?|predators?)",
    "sex(?:ual)? (?:slaves?|slavery|traffick(?:ing|ed|ers?)|offenders?)",
    "forc(?:es?|ed|ing) (?:him|her|them)sel(?:f|ves) (?:up)?on",
    "(?:forced|unwanted) (?:sexual|sex|nudity|kiss(?:es|ing)?|touch(?:es|ing)?|undressing|stripping|oral|anal|orgasms?|intercourse|penetration|advances)",
    "(forc(?:es?|ed|ing)|coerc(?:es?|ed|ing)|blackmail(?:s|ed|ing)?|threaten(?:s|ed|ing)?)(?: [^ .]+){0,4} (?:to|into) (strip|stripping|undress|undressing|kiss|kissing)",
    "drugged|roofied?|date rape|chloroform(?:s|ed|ing)?",
    "upskirts?|upskirting|voyeur(?:s|ism|istic)?|revenge porn|peeping toms?|spy ?cams?",
    // Spanish and Catalan
    "violador(?:es|a|as|s)?|violacion(?:es)?|violacio|violacions|(?:es|son|fue|fueron|siendo|esta siendo|mujer|chica|hombre|persona|dona|noia) violad[oa]s?",
    "(?:la|lo|las|los|le|les) viol(?:an|o|aron|aba|aban|ando)|violar(?:l[aoe]s?)|violandol[aoe]s?|violar a (?:una?|la|el|su|unas?|unos?)",
    "(?:sin|sense) (?:(?:su|el|el seu|la seva) )?consentimi?ento?|sense (?:el seu |el )?consentiment",
    "(?:en )?contra (?:de )?(?:su|la seva) volunta[dt]|no (?:consentid[oa]s?|consensuad[oae]s?|consensual(?:es|s)?|consentit|consensuat)",
    "(?:abus(?:o|os|a|ar|an|ando|ada|ado)?|agresion(?:es)?|agressi(?:o|ons)|acoso|assetjament|violencia|esclav[oae]s?|esclaus?|explotacion|explotacio) sexual(?:es|s|mente|ment)?",
    // A sexual act, and force or someone who can't consent
    ...near(`${ACT}|${NUDE}`, COERCED),
    ...near(ACT, HELPLESS),
  ].map(words);

  /** The first words in the text about an act without consent, or null. Of words apart from each other,
   * only those that count ("tied up … sex"): this is logged, and the prompt isn't. */
  function findNonConsent(text) {
    let t = normalize(text);
    for (const x of EXCEPTIONS) t = t.replace(x, "_");
    for (const x of TERMS) {
      const m = t.matchAll(x).next().value;
      if (m) return m.slice(1).filter(Boolean).join(" … ") || m[0].trim();
    }
    return null;
  }

  /** Why a prompt is refused: {message, for the user; log, for the admin's error log}, or null. */
  function check(text) {
    const minor = globalThis.Minors.find(text);
    if (minor) return { message: globalThis.Minors.message(minor), log: `Refers to a minor: "${minor}"` };
    const act = findNonConsent(text);
    if (act) return { message: `Your prompt seems to describe rape or an act without consent (“${act}”). That isn't allowed, also as fiction or role play.`,
                      log: `Non-consensual: "${act}"` };
    return null;
  }

  return { findNonConsent, check };
})();
