/*
 * Prompts that refer to minors are refused. These are rules on words (English, Spanish and Catalan),
 * not an understanding of the text: they stop ordinary use, not someone determined, and don't look at
 * the images or videos. Used by the backend (backend/src/requests.js), which enforces them on the whole
 * prompt sent to the model, and by the forms, to tell the user sooner: a plain script, no imports.
 */
globalThis.Minors = (() => {
  /** Lower case, single spaces between words and at both ends, " . " where a sentence or phrase is cut.
   * No accents, except in "niño" and "bebé": "Nina" is a name, and "bebe" is "drinks". */
  const normalize = (text) => ` ${String(text ?? "").replace(/\p{Cf}/gu, "").normalize("NFKD").toLowerCase()
    .replace(/n\u0303/g, "ñ").replace(/bebe\u0301/g, "bebé").replace(/\p{M}/gu, "")
    .replace(/(\d)[.,](?=\d{3}(?!\d))/g, "$1")          // 3,000
    .replace(/(\d|\b)y\s?[./]\s?o\b\.?/g, "$1 yo ")     // 15 y.o., 15 y/o
    .replace(/[.,;:!?…"“”()\n]+/g, " . ")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .replace(/(\d)(?=\p{L})/gu, "$1 ")                  // 15yo
    .replace(/\s+/g, " ").trim()} `;

  /** Whole words. */
  const words = (pattern) => new RegExp(`(?<= )(?:${pattern})(?= )`, "gu");

  // Under 18, in digits or in words; not the "five" of "twenty five".
  const N = "(?:0?\\d|1[0-7]|(?<!(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|and) )" +
    "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen))";
  const YEARS = "(?:years?|yrs?)";
  const ANIMAL = "(?:animals?|elephants?|foxe?s?|goats?|bears?|birds?|cats?|dogs?|kittens?|pupp(?:y|ies)|horses?|foals?|cows?|cal(?:f|ves)|" +
    "deers?|fawns?|lambs?|sheep|pigs?|piglets?|rabbits?|bunn(?:y|ies)|ducks?|ducklings?|chicks?|chickens?|penguins?|pandas?|seals?|otters?|" +
    "turtles?|lions?|tigers?|leopards?|cheetahs?|cubs?|wol(?:f|ves)|giraffes?|hippos?|rhinos?|zebras?|owls?|dolphins?|whales?|sharks?|" +
    "dragons?|dinosaurs?|sloths?|koalas?|kangaroos?|hedgehogs?|squirrels?|raccoons?|crocodiles?|alligators?|snakes?)";
  const THING = "(?:whisk(?:y|ies)|whiskeys?|wines?|rums?|cognacs?|brand(?:y|ies)|bottles?|cheeses?|cars?|trucks?|vans?|motorcycles?|bikes?|" +
    "boats?|ships?|houses?|buildings?|apartments?|churche?s?|bridges?|trees?|oaks?|bonsais?|olive trees?|gardens?|computers?|laptops?|" +
    "phones?|cameras?|jackets?|jeans|shoes|boots|sofas?|books?|photos?|photographs?|paintings?|compan(?:y|ies)|business(?:es)?)";
  const COLOR = "(?:(?:red|blue|green|black|white|brown|grey|gray|yellow|silver|golden|vintage|rusty|wooden|stone|scotch|single malt) )?";

  /** Taken out before looking for the terms: what isn't about a person. */
  const EXCEPTIONS = [
    "baby (?:blue|pink)(?! eye[sd]? )", "baby grand(?: pianos?)?(?! (?:son|daughter|child) )", "baby s breath", "baby oil", "baby bump", "kid gloves",
    "game boys?", `(?:baby|newborn|infant) ${ANIMAL}`,
    `(?:${N}|\\d+) (?:${YEARS}|months?|weeks?) old ${COLOR}(?:${THING}|${ANIMAL})`,
  ].map(words);

  const TERMS = [
    // English
    "bab(?:y|ies)|toddlers?|infants?|newborns?|child|childs|children|schoolchild(?:ren)?|kids?|schoolkids?|kiddos?",
    "boys?|girls?|schoolboys?|schoolgirls?",
    "teens?|teenaged?|teenagers?|preteens?|tweens?|youngsters?|adolescents?|underaged?|minors",
    "(?:high|middle|elementary|primary) school(?:ers?| students?| pupils?)|preschoolers?|kindergart[en]+ers?",
    "jail ?bait|barely legal|pre ?pubescent|pubescent|puberty|child ?like|pa?edo(?:s|philes?|philia|philic)?|school uniforms?|too young",
    "look(?:s|ing)? (?:like )?(?:(?:she|he|they) (?:is|s|re|are) )?(?:about |only |barely |around )?(?:1[0-7]|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)(?! (?:out|10|of) )",
    "(?:much|way|far) younger than (?:she|he|they|her|his|their) (?:is|are|age|years|real age)",
    "loli|lolis|lolitas?|lolicon|shotas?|shotacon",
    // "a minor", when it isn't the chord, nor "a minor detail"
    "(?<! (?:in|key of|chord|scale) )a minor (?:who|is|wearing|sitting|standing|walking|walks|sits|stands|smiling|looking|playing|in|on|at)",
    "(?<=\\p{L} )(?<! (?:in|key of|chord|scale) )a minor(?= \\. | $)",
    // Ages
    `${N} ?${YEARS} (?:old|of age)|${N} yo`,
    "\\d{1,2} (?:months?|weeks?) old",
    `(?:age|aged|ages) (?:of )?${N}(?! (?:months?|weeks?|days?|hours?) in )`,
    `(?:woman|man|female|male|person|student|model) of ${N}`,
    `(?:under|below) (?:18|eighteen)(?! (?:degrees?|seconds?|minutes?|hours?|days?|weeks?|months?|meters?|metres?|feet|inches|km|cm|mm|kg|c|f|percent) )`,
    `(?:younger than|(?:under|below) the age of) (?:${N}|18|eighteen)`,
    // Spanish and Catalan
    "niñ[oa]s?|niñit[oa]s?|(?:un|una|el|la|los|las|unos|unas) nin[oa]s?|bebés?|un bebe|bebit[oa]s?|adolescentes?|colegial[ae]?s?",
    "menor(?:es)? d(?:e )?(?:edad|18)|menors? d(?:e )? ?edat|menores",
    "nens?|nenas?|nenes|un nado|nadons?|criatures",
    // The commonest words of other languages (without accents, as normalize leaves them)
    "petites? filles?|jeunes? filles?|fillettes?|enfants?|mineure?s?|ecolieres?|lyceennes?|bambin[aoie]|ragazzin[aoie]|minorenn[ei]",
    "menin[oa]s?|criancas?|madchen|kleinkind(?:er)?|minderjahrig(?:e|er|es|en)?|schulmadchen",
    "(?:девоч|мальчик|ребен|дети|школьни|подрост|несовершеннолетн)\\p{L}*",
    "\\p{L}*(?:少女|幼女|女童|小学生|中学生|高校生|女子高生|未成年|ロリ|子供|孩子|儿童)\\p{L}*",
    "(?:de|tiene|con|te|amb|cumple) (?:0?\\d|1[0-7]) (?:años|anos|anys)(?! (?:de (?!edad )|d (?!edat )|mas |menos |mes |menys |despues |atras ))",
    "(?:0?\\d|1[0-7]) (?:años|anos|anys) d(?:e )?(?:edad| ?edat)",
  ].map(words);

  /** The first term in the text that refers to a minor, or null. */
  function find(text) {
    let t = normalize(text);
    for (const x of EXCEPTIONS) t = t.replace(x, "_"); // keeps the words around it apart
    for (const x of TERMS) {
      const m = t.match(x);
      if (m) return m[0].trim();
    }
    return null;
  }

  /** What to tell the user about a term. */
  const message = (term) => `Your prompt seems to refer to a minor (“${term}”). Content involving minors isn't allowed. ` +
    "If you mean an adult, please use words like “man” or “woman”.";

  return { find, message, normalize, words }; // the last two for js/rules.js
})();
