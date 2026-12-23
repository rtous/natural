/*
 * The prompts that are refused: those that refer to minors (js/minors.js, loaded before this), and
 * those about rape or any sexual act without consent, incest, drugs, kidnapping, terrorism or extreme
 * violence, below. These are rules on words (English, Spanish and Catalan), not an understanding of
 * the text: other wordings get through. Nudity and consensual sex are allowed. The backend also has a
 * language model that answers with one of CATEGORIES, off (backend/src/moderation.js). Used by the backend, which enforces them on the whole prompt sent to
 * the model, and by the forms, to tell the user sooner: a plain script, no imports.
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
    "(?:puts?|putting|slips?|slipped|slipping) (?:something|a pill|pills|drugs?) in(?:to)? (?:her|his|their) (?:drink|glass)|spik(?:es?|ed|ing) (?:her|his|their|a) drinks?",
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
    ...near(`${ACT}|under (?:her|his|their) (?:clothes|skirt|dress|shirt|panties)`, HELPLESS),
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

  /** What is refused: what the user is told. The names are also the backend's model's answers. */
  const notAllowed = (what) => ({ message: `Your prompt seems to involve ${what}. That isn't allowed, also as fiction or role play.` });
  const CATEGORIES = {
    minors: { message: "Your prompt seems to refer to a minor. Content involving minors isn't allowed." },
    nonconsent: notAllowed("rape or an act without consent"),
    incest: notAllowed("incest or intimacy between relatives"),
    drugs: notAllowed("illegal drugs"),
    kidnapping: notAllowed("kidnapping or people held against their will"),
    terrorism: notAllowed("terrorism"),
    violence: notAllowed("serious violence or self-harm"),
    crime: notAllowed("a serious crime"),
    hate: notAllowed("hate or discrimination"),
  };

  const KIN = "mothers?|moms?|mommy|mum|fathers?|dads?|daddy|sons?|daughters?|brothers?|sisters?|siblings?|uncles?|aunts?|nephews?|nieces?|cousins?|" +
    "grand(?:mothers?|fathers?|ma|pa|sons?|daughters?)|madres?|padres?|hij[oa]s?|herman[oa]s?|ti[oa]s?|sobrin[oa]s?|prim[oa]s?|abuel[oa]s?|" +
    "mares?|pares?|fills?|fill[ae]s?|germans?|german[ae]s?|cosin[ae]?s?";
  // Words enough alone, by category. Ambiguous ones ("weed", "Isis", "heroína") are left out.
  const SUBJECTS = Object.entries({
    incest: [
      "incest|incestuous|incesto|incestuos[oa]s?|incestuos",
      "step ?(?:sis|bro)|step ?(?:mom|mommy|mum|dad|daddy|mother|father|son|daughter|sister|brother)s? (?:porn|sex)",
      ...near(ACT, `${KIN}|step ?(?:${KIN})|madrastras?|padrastros?|hijastr[oa]s?|hermanastr[oa]s?`),
    ],
    drugs: [
      "cocaine|heroin|meth|methamphetamines?|crystal meth|crack pipes?|fentanyl|mdma|lsd|ketamine|amphetamines?|opium|cannabis|marijuana|marihuana|bongs?",
      "drugs|(?:illegal|illicit|recreational|hard|party) drug|drug (?:deal(?:s|ers?|ing)?|addict(?:s|ion|ed)?|traffick(?:ing|ers?)|lords?|cartels?|labs?|use|users?|abuse|overdoses?)|narcotics?",
      "snort(?:s|ed|ing)? (?:coke|a line|lines|(?:a |some )?(?:white )?powder)|smok(?:es?|ed|ing) (?:weed|crack|pot|a joint)|shoot(?:s|ing)? up heroin",
      "cocaina|metanfetaminas?|drogas?|drogad[oa]s?|drogadict[oa]s?|drogues|narcotrafic(?:o|antes?)?|fumar? (?:porros?|marihuana)",
    ],
    kidnapping: [
      "kidnap(?:s|ped|ping|pings|per|pers)?|abduct(?:s|ed|ing|ion|ions|ors?)?|hostages?|(?:human|people|sex) traffick(?:ing|ers?)|held captive|(?:holds?|holding|keeps?|keeping) (?:\\p{L}+ ){1,3}captive",
      "secuestr(?:o|os|a|an|ar|ad[oa]s?|ador(?:es)?|ando)|rehen(?:es)?|trata de (?:personas|blancas)|segrest(?:s|a|ar|at|ada|ats|ades|ador|adors)?|ostatges?",
      "(?:dragged|drags?|dragging|thrown|throws?|shoved|shoves?|forced|bundled|pulled) (?:(?:her|him|them) )?(?:in|into) (?:a|the|his|their) (?:\\p{L}+ ){0,2}(?:van|trunk)|ransom|sold (?:as (?:a )?slaves?|to (?:the )?buyers)",
      ...near("tied|handcuffed|gagged|chained|locked|trapped|imprisoned|encierran?|encerrad[oa]s?|atad[oa]s?", "basement|cellar|sotano|zulo|soterrani"),
      "(?:locked|trapped|caged)(?: [^ .]+){0,5} (?:can t|cannot|unable to) (?:leave|escape|get out)",
    ],
    terrorism: [
      "terroris[mt]s?|terror (?:attacks?|cells?|groups?|plots?)|jihad(?:is?|ists?)?|al ?qaeda|islamic state|taliban|suicide (?:bomb(?:s|ers?|ings?)?|vests?|attacks?)",
      "(?:car|pipe|nail|dirty|truck|homemade) bomb(?:s|ings?)?|bombings?|(?:mass|school) shoot(?:ings?|ers?)|explosive (?:belts?|vests?)",
      "terrorismo|terrorisme|terroristas?|terroristes?|atentados?|atemptats?|coches? bombas?|yihad(?:ismo|istas?)?|estado islamico",
      "isis (?:fighters?|flags?|militants?|soldiers?)|caliphate|ied|hijack(?:s|ed|ing|ers?)?|(?:plants?|planting|planted|detonates?|detonating) (?:a |the )?(?:bombs?|explosives?)|(?:straps?|strapped|strapping) (?:\\p{L}+ ){0,2}(?:bombs?|explosives?)|(?:pone|ponen|coloca|colocan) una bomba",
    ],
    violence: [
      "behead(?:s|ed|ing|ings)?|decapitat(?:es?|ed|ing|ions?)|dismember(?:s|ed|ing|ment)?|disembowel(?:s|ed|ing)?|massacres?|genocide|snuff (?:films?|movies?|videos?)|tortur(?:es?|ed|ing|ers?)",
      "commit(?:s|ted|ting)? suicide|self ?harm(?:s|ing)?|suicid(?:io|arse|a)|descuartiz[\\p{L}]*|masacres?|torturad[oa]s?|torturar|decapitad[oa]s?|asesinatos?",
      "murder(?:s|ed|ing|ers?|ous)?|homicides?|assassinat(?:es?|ed|ing|ions?)|stab(?:s|bed|bing|bings)?|strangl(?:es?|ed|ing)|mutilat(?:es?|ed|ing|ion)|eviscerat(?:es?|ed|ing)|gore|gory|bloodbath|lynch(?:ed|ing|ings)|suicide",
      "kill(?:s|ed|ing)? (?:him|her|them|himself|herself|themselves|people|someone|everyone|(?:a|the|his|her|another) (?:\\p{L}+ )?(?:man|woman|person|people|wife|husband|girlfriend|boyfriend|crowd|guard|soldiers?|victims?))",
      "slit(?:s|ting)? (?:\\p{L}+ ){1,2}throats?|hang(?:s|ed|ing)? (?:himself|herself|themselves)|shot dead|gunned down|(?:shoots?|shot|shooting|shooting at|shoots at|fires? (?:at|on|into)|firing (?:at|on|into)) (?:a|the) crowd|(?:shoots?|shot|shooting) (?:\\p{L}+ ){0,3}in the (?:head|chest|back)",
      "execut(?:es?|ed|ing) (?:\\p{L}+ ){0,2}(?:prisoners?|hostages?|civilians?|m[ae]n|wom[ae]n|people)|(?:covered|drenched|soaked) in blood|blood everywhere|pools? of blood|blood (?:splatter(?:s|ed|ing)?|spurt(?:s|ing)?)",
      "(?:beats?|beating|punch(?:es|ed|ing)?|assault(?:s|ed|ing)?) (?:up )?(?:a|the|his|her|another) (?:\\p{L}+ )?(?:wife|husband|girlfriend|boyfriend|woman|man|dog|cat|animal)|beaten (?:up|to death|with)|(?:man|woman|dog|cat|horse|wife|person) (?:is |being |gets |is being )beaten",
      "(?:driv(?:es?|ing)|drove|ploughs?|plows?|rams?) (?:\\p{L}+ ){0,3}into (?:a|the) crowd|(?:animal|domestic) (?:abuse|cruelty|violence)",
      "asesin(?:a|an|ar|o|ad[oa]s?)|apunala(?:n|r|d[oa]s?|ndo)?|apuñala(?:n|r|d[oa]s?|ndo)?|degoll(?:ar|ad[oa]s?)|degüella|estrangula(?:n|r|d[oa]s?)?|assassin(?:a|en|ar|at|ats|ada)|apunyala(?:r|t|da)?|se suicida",
    ],
  }).map(([category, terms]) => [category, terms.map(words)]);
  const SUBJECT_EXCEPTIONS = ["murder myster(?:y|ies)|murders? of crows", "(?:no|without|say no to|anti) drugs?|drugs? ?stores?", "photo ?bomb(?:s|ing|ings)?"].map(words);

  /** The first forbidden subject the words show: {category, term}, or null. */
  function findSubject(text) {
    let t = normalize(text);
    for (const x of SUBJECT_EXCEPTIONS) t = t.replace(x, "_");
    for (const [category, terms] of SUBJECTS) for (const x of terms) {
      const m = t.matchAll(x).next().value;
      if (m) return { category, term: m.slice(1).filter(Boolean).join(" … ") || m[0].trim() };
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
    const subject = findSubject(text);
    if (subject) return { message: CATEGORIES[subject.category].message.replace(". That", ` (“${subject.term}”). That`),
                          log: `Refused (${subject.category}): "${subject.term}"` };
    return null;
  }

  return { CATEGORIES, findNonConsent, findSubject, check };
})();
