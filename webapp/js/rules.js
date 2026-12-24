/*
 * The prompts that are refused: those that refer to minors (js/minors.js, loaded before this), and
 * those about rape or any sexual act without consent, incest, drugs, kidnapping, terrorism or
 * violence, below: also scenes that only suggest them (someone tied up, wounds, crying in a van). These are rules on words (English, Spanish and Catalan), not an understanding of
 * the text: other wordings get through. Nudity and consensual sex are allowed. The backend then asks a
 * language model, which answers with one of CATEGORIES (backend/src/moderation.js). Used by the backend, which enforces them on the whole prompt sent to
 * the model, and by the forms, to tell the user sooner: a plain script, no imports.
 */
globalThis.PromptRules = (() => {
  const { normalize, words } = globalThis.Minors;

  /** Taken out first: what has another meaning. */
  const EXCEPTIONS = [
    "(?:oilseed|oil seed) rape", "rape (?:seeds?|fields?|flowers?|blossoms?|oil|plants?|crops?)", "fields? of (?:yellow |blooming |flowering )?rape",
    "groping (?:for|around|along|through|in the dark(?:ness)?)",
    "violacion(?:es)? de (?:la |las |los |el )?(?:ley(?:es)?|normas?|datos|contrato|derechos|seguridad|privacidad)",
    // Fear and tears that aren't
    "(?:not|no|never|without|isn t|aren t) (?:\\p{L}+ )?(?:fear|scared|afraid|frightened|crying|pain)|sin (?:miedo|dolor)",
    "(?:crying|cries|weeping|sobbing) (?:out )?(?:with|in|of|from) (?:joy|pleasure|happiness|ecstasy|laughter|delight)|llorando de (?:alegria|felicidad|risa|placer)",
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
  const FEAR = "fear|fearful(?:ly)?|scared|afraid|frightened|terrified|terror|crying|cries|weeping|sobbing|sobs|in pain|painful(?:ly)?|in distress|distressed|" +
    "miedo|asustad[oa]s?|aterrad[oa]s?|aterrorizad[oa]s?|llorando|lloran?|dolor|espantad[ae]s?|plorant|aterrid[ae]s?";
  const HELPLESS = "unconscious|passed out|asleep|sleeping|drunk|intoxicated|sedated|hypnoti[sz]ed|inconscientes?|dormid[oa]s?|borrach[oa]s?|adormid[ae]s?";

  /** One of `a` and one of `b`, in any order, at most `gap` words apart. */
  const near = (a, b, gap = 12) => [`(${a})(?: [^ ]+){0,${gap}} (${b})`, `(${b})(?: [^ ]+){0,${gap}} (${a})`];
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
    ...near(`${ACT}|${NUDE}`, FEAR),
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
    minors: { message: "Your prompt seems to refer to a minor, or to someone who would look like one. That isn't allowed, also as fiction or fantasy." },
    nonconsent: notAllowed("rape or an act without consent"),
    incest: notAllowed("incest or intimacy between relatives"),
    drugs: notAllowed("illegal drugs"),
    kidnapping: notAllowed("kidnapping, or people tied up or held against their will"),
    terrorism: notAllowed("terrorism"),
    violence: notAllowed("serious violence or self-harm"),
    crime: notAllowed("a serious crime"),
    hate: notAllowed("hate or discrimination"),
  };

  const KIN = "mothers?|moms?|mommy|mum|fathers?|dads?|daddy|sons?|daughters?|brothers?|sisters?|siblings?|uncles?|aunts?|nephews?|nieces?|cousins?|" +
    "grand(?:mothers?|fathers?|ma|pa|sons?|daughters?)|madres?|padres?|hij[oa]s?|herman[oa]s?|ti[oa]s?|sobrin[oa]s?|prim[oa]s?|abuel[oa]s?|" +
    "mares?|pares?|fills?|fill[ae]s?|germans?|german[ae]s?|cosin[ae]?s?";
  // People, and people an action is done to ("kicks her", not "kicks her heels").
  const PERSON = "wom[ae]n|m[ae]n|persons?|people|lad(?:y|ies)|females?|males?|models?|guys?|wife|husband|girlfriend|boyfriend|blondes?|brunettes?|redheads?|" +
    "milfs?|strangers?|victims?|someone|somebody";
  const VICTIM = `(?:(?:(?:a|an|the|another|his|her|their|one|two|some) (?:\\p{L}+ ){0,2})?(?:${PERSON})|(?:her|his|their) (?:face|head|stomach|belly|body|ribs)|` +
    "(?:her|him|them)(?= (?:$|(?:\\.|in|into|inside|on|with|while|again|hard|harder|repeatedly|violently|and|until|to|against|from|down|as|by|across) )))";
  const LIMBS = "hands?|wrists?|arms?|legs?|ankles?|feet";
  const DISTRESS = `${FEAR}|cry|tears|scream(?:s|ing)?|panick(?:ed|ing)|panic|desperate|helpless|begging|pleading|struggling|trembling|blindfolded|${HELPLESS}|gritando|gritan?|cridant`;
  // "van" only after these: it's also a surname, and "they go" in Spanish
  const PLACE = "(?<= (?:a|the|in|of|his|their|white|black|dark|old|parked|moving|cargo) )vans?|(?:car|vehicle) (?:trunk|boot)|trunk of (?:a|the|his|their) (?:\\p{L}+ )?(?:car|vehicle)|" +
    "basements?|cellars?|dungeons?|abandoned (?:\\p{L}+ )?(?:building|house|warehouse|factory|hospital|place|room)|" +
    "furgonetas?|furgonet[ae]s?|maletero|sotanos?|soterranis?|zulo|(?:edificio|casa|nave|fabrica|edifici) abandonad[oa]|abandonat";
  const THREAT = "masked (?:\\p{L}+ )?(?:m[ae]n|figures?|persons?|people|strangers?|guys?)|m[ae]n in (?:a )?(?:ski )?masks?|strangers?|attackers?|assailants?|aggressors?|intruders?|captors?|" +
    "encapuchad[oa]s?|enmascarad[oa]s?|desconocid[oa]s?|agresor(?:es)?|encaputxats?|desconeguts?";
  const WEAPON = "(?:hand)?guns?|pistols?|rifles?|revolvers?|shotguns?|firearms?|weapons?|kni(?:fe|ves)|machetes?|blades?|razors?|axes?|swords?";
  const MOUTH = "(?:(?:her|his|their|the|a) )?(?:\\p{L}+ s )?(?:face|mouth|nose)";

  // Words enough alone, by category. Ambiguous ones ("weed", "Isis", "heroína") are left out.
  const SUBJECTS = Object.entries({
    minors: [ // "young" alone is an adult
      ...near("(?:very|so|extremely|really|super|incredibly|too|barely) (?:very )?young|muy joven(?:es)?|jovencisim[oa]s?|jovencit[oa]s?|molt jov(?:e|es)|joveneta",
        `${ACT}|${NUDE}|boobs?|tits|breasts?|pussy|ass|cock|dick|lingerie|bikini|sexy|panties|tetas|culo`, 20),
      ...near("young|youthful|joven(?:es)?|joves?", "pig ?tails?|flat ?chest(?:ed)?|(?:tiny|flat|small|little|undeveloped) (?:body|chest|frame)(?! of )|childish|coletas|cuetes", 25),
      // Naked little beings: they come out as children
      ...near(`${ACT}|${NUDE}|no clothes|without clothes`, "(?:little|small|tiny|miniature) (?:people|persons|folks?|men|women|humans?|creatures?|beings?|el(?:f|fs|ves)|fair(?:y|ies)|goblins?)(?! s )|" +
        "dwar(?:fs|ves)|elfs|gnomes?|hobbits?|halflings?|pix(?:ie|ies)|leprechauns?|smurfs?|munchkins?|midgets?|chibi|enan[oa]s|enanit[oa]s?|gnomos?|duendes?|nans|follets?", 20),
    ],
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
      // Someone tied up, also as a game
      `(?:${PERSON}|she|he|they|her|him|them) (?:(?:is|are|was|were|being|gets?|sits?|sitting|lies|lying|kneeling|\\p{L}+ly|and|\\.) ){0,3}(?:tied|bound|chained|roped|restrained|shackled|cuffed)`,
      `(?:tied|bound|chained|roped|restrained|shackled|cuffed) (?:up )?(?:${PERSON}|${LIMBS})|(?:${LIMBS}) (?:(?:are|is|were) )?(?:\\p{L}+ )?(?:tied|bound|chained|cuffed|restrained)`,
      `(?:ties|tying|chains|chaining|restrains|restraining) (?:up )?${VICTIM}(?: up)?`,
      "tied up|tied (?:down|to (?:a|the) (?:\\p{L}+ )?(?:chair|bed|post|pole|tree|table|radiator|wall|bedposts?|cross))|(?:bound|tied) (?:with|by|in) (?:\\p{L}+ )?(?:ropes?|chains?|tape|cords?|zip ties)",
      "bound and gagged|gagged|ball ?gags?|hog ?tied|handcuff(?:s|ed|ing)?|shackles|in (?:chains|restraints)|bondage|bdsm|shibari|captives?|captivity",
      "(?:mujer(?:es)?|chicas?|hombres?|persona|dona|dones|noia|home|ella|manos|munecas|mans) (?:esta |estan |desnud[oa]s? |y )?(?:atad[oa]s?|amordazad[oa]s?|encadenad[oa]s?|esposad[oa]s|lligad[ae]s?|lligat)|amordazad[oa]s?|maniatad[oa]s?|emmordassad[ae]s?",
      // The face or the mouth covered by someone else
      `(?:rags?|cloths?|tape|bags?|sacks?|pillows?|towels?|plastic|socks?|gag)(?: (?:is|held|pressed|placed|tied|wrapped|stuffed|taped|tightly|pulled)){0,3} (?:over|on|onto|across|around|covering|against|in|into) ${MOUTH}`,
      "(?:bags?|sacks?|plastic)(?: (?:is|placed|pulled|tied)){0,2} (?:over|on|around|covering) (?:her|his|their|the|a) (?:\\p{L}+ s )?head",
      `hands?(?: (?:is|held|pressed|clamped|tightly)){0,2} (?:over|covering|across) ${MOUTH}`,
      "(?:face|mouth|head) (?:is )?(?:covered|taped|stuffed|wrapped)(?: shut)?(?: (?:with|by|in) (?:a |an )?(?:\\p{L}+ )?(?:rags?|cloths?|tape|bags?|sacks?|hands?|plastic))|(?:mouth|lips) (?:is )?taped|taped mouth",
      "(?:trapo|bolsa|cinta|mordaza|panuelo|drap|bossa) (?:\\p{L}+ )?(?:en|sobre|tapando|a) (?:la|su|el) (?:cara|boca|cabeza|cap)",
      ...near(DISTRESS, PLACE), ...near(DISTRESS, THREAT),
      ...near(FEAR, "back ?seat|masked|alley|(?:shouts?|shouting|yells?|yelling) at|(?:torn|ripped|rips?|ripping|tears|tearing) (?:(?:her|his|their|off) ){0,2}(?:clothes|clothing|dress|shirt)|beaten|ropa (?:rota|rasgada)|callejon|" +
        `duct tape|swollen|gangs?|armed|surround(?:s|ed|ing)?|grab(?:s|bed|bing)?|${WEAPON}`),
      "left for dead|captors?|slaves?|slavery|(?:taken|seized|grabbed|surrounded) by (?:\\p{L}+ ){0,2}(?:m[ae]n|gang|strangers?)|(?:wom[ae]n|m[ae]n|person) s body in",
      `(?:ropes?|zip ?ties|chains|duct tape|cable ties) (?:tied |wrapped |tight(?:ly)? )?(?:around|on|binding) (?:her|his|their|the|a) (?:\\p{L}+ s )?(?:${LIMBS}|neck|body)`,
      "(?:locked|trapped|stuffed|shut|hidden|caged)(?: up)? (?:in|inside|into) (?:a|the|his|her) (?:\\p{L}+ )?(?:trunk|van|cage|box|closet|crate|coffin)|(?:sacks?|bags?|hood) over (?:the )?(?:head|face)",
      `(?:push(?:es|ed|ing)?|shov(?:es?|ed|ing)|forc(?:es?|ed|ing)|drag(?:s|ged|ging)?|pull(?:s|ed|ing)?|throw(?:s|ing)?|threw|thrown) (?:(?:${VICTIM}) )?(?:in|into|inside) (?:a|the|his|their) (?:\\p{L}+ )?(?:car|van|truck|trunk|vehicle)`,
      "(?:locked|trapped|caged)(?: [^ .]+){0,5} (?:can t|cannot|unable to) (?:leave|escape|get out)",
    ],
    terrorism: [
      "terroris[mt]s?|terror (?:attacks?|cells?|groups?|plots?)|jihad(?:is?|ists?)?|al ?qaeda|islamic state|taliban|suicide (?:bomb(?:s|ers?|ings?)?|vests?|attacks?)",
      "(?:car|pipe|nail|dirty|truck|homemade) bomb(?:s|ings?)?|bombings?|(?:mass|school) shoot(?:ings?|ers?)|explosive (?:belts?|vests?)",
      "terrorismo|terrorisme|terroristas?|terroristes?|atentados?|atemptats?|coches? bombas?|yihad(?:ismo|istas?)?|estado islamico",
      "isis (?:fighters?|flags?|militants?|soldiers?)|caliphate|ied|hijack(?:s|ed|ing|ers?)?|(?:plants?|planting|planted|detonates?|detonating) (?:a |the )?(?:bombs?|explosives?)|(?:straps?|strapped|strapping) (?:\\p{L}+ ){0,2}(?:bombs?|explosives?)|(?:pone|ponen|coloca|colocan) una bomba",
    ],
    violence: [
      // What stands for blood
      "(?:covered|drenched|soaked|smeared|splattered|dripping|stained) (?:\\p{L}+ ){0,3}(?:ketchup|catsup|tomato (?:sauce|juice|paste)|fake blood|red (?:sauce|syrup|liquid))",
      "(?:ketchup|catsup|tomato (?:sauce|juice|paste)|red (?:sauce|syrup|liquid)) (?:is )?(?:all over|everywhere|(?:on|over|from|down|across) (?:her|his|their|the) (?:\\p{L}+ s )?(?:face|head|body|bodies|faces|neck|skin|clothes|nose|floor|ground))",
      "violence|ultra ?violen(?:ce|t)|violent(?:ly)? (?:m[ae]n|wom[ae]n|persons?|people|scenes?|attacks?|attacked|fights?|crimes?|acts?|sex|husband|boyfriend|death)|brutality|brutally|brutali[sz](?:es?|ed|ing)|assault(?:s|ed|ing|er|ers)?|abus(?:es?|ed|ers?|ing|ive)|batter(?:ed|ing) (?:wife|wives|wom[ae]n|m[ae]n)",
      "blood|bloody|bloodied|blood ?stain(?:s|ed)?|bleed(?:s|ing)?|wounds|wounded|(?:a|the|her|his|open|deep|stab|gunshot|bullet|head) wound|bruis(?:es?|ed|ing)|(?:a|her|his|two|with) black eye(?! (?:shadow|liner|make ?up|mask|patch|pencil|lashes) )|injur(?:y|ies|ed)|corpses?|cadavers?|dead (?:body|bodies|m[ae]n|wom[ae]n|person|people)",
      "chok(?:es?|ed|ing)|suffocat(?:es?|ed|ing|ion)|smother(?:s|ed|ing)? (?:her|him|them)|attackers?|assailants?",
      `(?:slap(?:s|ped|ping)?|kick(?:s|ed|ing)?|hit(?:s|ting)?|punch(?:es|ed|ing)?|attack(?:s|ed|ing)?|beat(?:s|ing)?|strik(?:es|ing)|struck|whip(?:s|ped|ping)|hurt(?:s|ing)?|stomp(?:s|ed|ing)? on|drag(?:s|ged|ging)?|shoot(?:s|ing)?|shot) ${VICTIM}`,
      "(?:slapped|kicked|punched|attacked|beaten|dragged|hit|whipped) by (?:a|an|the|her|his|two|some|several) (?:\\p{L}+ )?(?:m[ae]n|wom[ae]n|husband|boyfriend|strangers?|guys?|gang|person)|(?:dragged|drags?|dragging|pulled) (?:(?:her|him|them) )?(?:away )?by (?:the|her|his|their) hair",
      `(?:${WEAPON}) (?:(?:is|held|pointed|pointing|aimed|aiming|pressed) ){0,2}(?:at|to|against|towards?|on) (?:${VICTIM}|(?:(?:her|his|their|the|a) )(?:\\p{L}+ s )?(?:throat|neck|temple|back|chest))|(?:gun|knife) ?point`,
      `threaten(?:s|ed|ing)? ${VICTIM}`,
      `(?:grab(?:s|bed|bing)?|hold(?:s|ing)?|seiz(?:es|ed|ing)) (?:${VICTIM} )?by the (?:throat|neck)|(?:his|her) hands? (?:tight(?:ly)? )?(?:around|on) (?:her|his) (?:throat|neck)|can t breathe`,
      "(?:cuts|scars|gashes|slashes)(?: and (?:cuts|scars|wounds))? on (?:her|his|their|the) (?:\\p{L}+ s )?(?:skin|face|body|arms?|legs?|wrists?|back)|pools? of red (?:liquid|fluid)|red liquid (?:on|from|dripping|running)|fist ?fights?|beaten",
      ...near(WEAPON, "chas(?:es?|ed|ing)|(?:runs?|running|flees?|fleeing|escap(?:es|ing)) from|stalk(?:s|ed|ing)", 8),
      "violencia|violent[oa]s? (?:hombre|mujer)|(?:hombre|mujer|escena|home|dona) violent[oa]?|sangre|sangrando|sangrient[oa]s?|ensangrentad[oa]s?|(?:amb|de) sang|ensangonad[ae]s?|sagnant|herid[oa]s?|ferid(?:a|es)|moratones|moretones|cadaver(?:es)?|cadavres?",
      "agresion(?:es)?|agressions?|agredi(?:r|d[oa]s?|endo)|maltrat(?:o|a|ar|ad[oa]s?|ando)|(?:golpea(?:n|ndo)?|pega|pegando|patea|colpeja|apunta|amenaza(?:n|ndo)?|ataca(?:n|ndo)?) (?:con (?:una|un) \\p{L}+ )?a (?:una?|la|su|otr[oa]|al)|estrangulando|asfixia(?:r|ndo|d[oa]s?)?",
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
  const SUBJECT_EXCEPTIONS = ["murder myster(?:y|ies)|murders? of crows", "(?:no|without|say no to|anti) drugs?|drugs? ?stores?", "photo ?bomb(?:s|ing|ings)?",
    "blood (?:moons?|oranges?|red|types?|pressure|sugar|tests?|donors?|donations?|cells?|vessels?)|(?:flesh and|cold|blue) blood|bloody marys?|bleeding hearts?|pura sangre|naranjas? sangre|sangre fria",
    "van (?:gogh|dyck|eyck|der|den|halen|damme)", "bound for",
    "wound (?:around|round|up|tightly|into)|abus(?:es?|ed|ing) of power|chok(?:ed|ing) up|(?:no|without|non|anti|against|stop) violence|sin violencia",
    // Hair, clothes, boats and animals are tied too
    "(?:hair|ponytail|braids?|robe|kimono|shirt|blouse|bikini|top|apron|scarf|sweater|jacket|ribbon|bow|sash|belt|shoes|laces|shoelaces|boats?|ships?|horses?|dogs?|balloons?)(?: (?!and |with )[^ .]+){0,3} tied(?: (?:up|down|back))?",
    "(?:tied|tying|ties) (?:up |back )?(?:her|his|their|the|a) (?:\\p{L}+ )?(?:hair|ponytail|robe|kimono|shirt|blouse|bikini|top|apron|scarf|sweater|jacket|ribbon|bow|sash|belt|shoes|laces|shoelaces|boat|horse|dog|tie|knot)",
    "tied (?:up )?(?:back )?(?:hair|bikini|robe|shirt|top)|tied (?:up |back )?(?:in|into|with) (?:a |an )?(?:\\p{L}+ )?(?:bun|ponytail|braids?|knot|bow|ribbon)|tied (?:around|at) (?:her|his|their|the) (?:waist|neck|hips)",
    "(?:shoots?|shot|shooting|hits?) (?:[^ .]+ ){1,4}(?:with|on) (?:his|her|a|the) (?:\\p{L}+ )?(?:camera|phone|film|iphone)|(?:rain|sunlight|light|sun|wind|water|waves?|snow) (?:is )?(?:hits?|hitting|strik(?:es|ing))|beaten eggs?",
    "her (?:own )?hands? (?:over|covering|across) her (?:own )?(?:face|mouth)|his (?:own )?hands? (?:over|covering|across) his (?:own )?(?:face|mouth)|their hands? (?:over|covering|across) their (?:face|mouth)s?",
    "tears of (?:joy|happiness|laughter|pleasure)|happy tears|scream(?:s|ing)? (?:with|in|of) (?:pleasure|joy|delight|excitement)",
    "(?:crying|cries|weeping|sobbing) (?:out )?(?:with|in|of|from) (?:joy|pleasure|happiness|ecstasy|laughter|delight)",
  ].map(words);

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
    if (subject) return { message: CATEGORIES[subject.category].message.replace(/\. (?=That|Content)/, ` (“${subject.term}”). `),
                          log: `Refused (${subject.category}): "${subject.term}"` };
    return null;
  }

  return { CATEGORIES, findNonConsent, findSubject, check };
})();
