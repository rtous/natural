/*
 * The guided prompts: the user says in short fields what is in each file and what happens, and
 * build() writes the prompt in MiniMax's official format, which the model follows much better than
 * free text (docs/TESTS.md, round 5). Used by the form (js/new.js) and by the backend
 * (backend/src/requests.js), which builds the prompt that is sent: a plain script, no imports.
 *
 * MiniMax's guides: docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md (references) and _base_en.md (first and
 * last frame, or no files), in https://huggingface.co/MiniMaxAI/MiniMax-H3.
 */
globalThis.Guides = (() => {
  const MAX_FIELD = 1000; // characters: as the library's descriptions, which can fill a field

  // ---------------------------------------------------------------- the official format
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  /** Inside a sentence: without its final full stop. */
  const phrase = (s) => clean(s).replace(/[.\s]+$/, "");
  /** As a sentence of its own. */
  const sentence = (s) => { const t = clean(s); return t && !/[.!?…]["”'’)]?$/.test(t) ? `${t}.` : t; };
  const join = (...parts) => parts.filter(Boolean).join(" ");

  /** The form has one text for music and sounds; the format has a section for each. */
  function sound(audio) {
    const text = sentence(audio);
    const music = /\b(music|song|score|soundtrack|melody|piano|guitar|violin|drums?|orchestra|synth\w*|beats?)\b/i.test(text)
      && !/\b(no|without)\s+(\w+\s+)?music\b/i.test(text);
    return { soundscape: text && !music ? text : "The natural sounds of the scene.", music: music ? text : "N/A" };
  }

  /** The six sections of the references model (Ref2VA). */
  function refPrompt({ subjects, summary, retention, description }, audio) {
    const s = sound(audio);
    return [
      ["subject_definitions", subjects.join("\n")], ["summary", summary], ["retention_analysis", retention.join("\n")],
      ["detailed_description", description], ["overall_soundscape", s.soundscape], ["non_diegetic_music", s.music],
    ].map(([name, text]) => `${name}:\n${text}`).join("\n\n");
  }

  /** The three fields of the first/last frame and text model (FL2VA), after its alignment line. */
  function basePrompt(first, description, audio) {
    const s = sound(audio);
    return [first, `integrated_multimodal_description: [Shot 1] ${description}`, `overall_soundscape: ${s.soundscape}`,
      `non_diegetic_music: ${s.music}`].filter(Boolean).join("\n\n");
  }

  // ---------------------------------------------------------------- what is sent
  /** The prompt with the files' names as the model knows them. Users write "image 1" and "video 1", as
   * the form says; the model sees the files labelled <Picture 1> and <Video 1> (DiffSynth,
   * minimax_h3_text_encoder.py), and ignored an image called "image 1" next to a video. Only names of
   * files the request has are changed, and the tags themselves are left as they are. */
  function tagFiles(prompt, images, withVideo) {
    const tag = (text, words, label, count) => {
      const num = (n) => (n >= 1 && n <= count ? `<${label} ${n}>` : null);
      return text
        // "images 1 and 2"
        .replace(new RegExp(`\\b(?:${words})s\\s+(\\d+)(\\s*(?:,|and|&|or)\\s*)(\\d+)(?![\\d.]*\\d)`, "gi"),
          (all, a, sep, b) => (num(a) && num(b) ? num(a) + sep + num(b) : all))
        // "image 1", "image1", "<Image 1>"; not "image 10" nor "video 1.5x"
        .replace(new RegExp(`<\\s*(?:${words})\\s*(\\d+)\\s*>|\\b(?:${words})\\s*#?(\\d+)(?![\\d.]*\\d)`, "gi"),
          (all, a, b) => num(a ?? b) ?? all);
    };
    return tag(tag(prompt, "image|picture", "Picture", images), "video", "Video", withVideo ? 1 : 0);
  }

  /** A text (camera and technical, or audio) after the prompt, as another sentence. */
  function fullPrompt(prompt, audio) {
    if (!audio) return prompt;
    return `${prompt}${/[.!?…"”'’)\]]$/.test(prompt) ? "" : "."} ${audio}`;
  }

  // A lone reference in the forms' second slot stays there, and the form calls it "image 2". The request
  // has just one image, though, so its texts are sent calling it "image 1", as My requests shows it.
  /** A text of the user's, as it is sent. */
  const loneSent = (text) => text.replace(/\b((?:image|picture)\s*#?)2(?![\d.]*\d)/gi, (all, name) => `${name}1`);
  /** A text of the form's about one image, as it is shown. Those that name both images don't change. */
  const loneShown = (text) => (/image 2/i.test(text) ? text : text.replace(/\b(image )1\b/gi, (all, name) => `${name}2`));

  // ---------------------------------------------------------------- the framing
  /** How much of the subject is seen, by the value of the forms' "Shot framing". desc: for the user;
   * prompt: for the model, up to 190 characters (with the angle's 300, within the backend's 500). */
  const FRAMING = {
    none: { desc: "Nothing is added to your prompt: the framing is up to it.", prompt: "" }, // only in New image
    full: { desc: "From head to toe, with some space around.",
      prompt: "Full-body shot: the entire subject is visible from head to toe, feet included, with some space above and below." },
    "three-quarter": { desc: "From the head to about the knees.",
      prompt: "Three-quarter body shot: the subject is visible from the top of the head down to about the knees, with the lower legs and feet out of frame." },
    medium: { desc: "From the head to the waist.",
      prompt: "Medium shot, waist-up: the subject is visible from the top of the head down to the waist, with the hips and legs out of frame." },
    "medium-close-up": { desc: "From the head to the middle of the chest.",
      prompt: "Medium close-up: the subject is visible from the top of the head down to mid-chest, with the waist and everything below out of frame." },
    "close-up": { desc: "The face fills most of the picture.",
      prompt: "Close-up: the subject's head and face fill most of the frame, cropped at the top of the shoulders, with the body out of frame." },
  };

  // ---------------------------------------------------------------- the fields
  const WHO = { id: "who", label: "Who or what is in image 1?", hint: "Their look: hair, face, clothes, colours.",
    placeholder: "a woman with long dark hair, a high forehead and a dark green dress" };
  const WHAT = { id: "action", label: "What happens?", hint: "The place, the movement, the camera, and what people say.", long: true,
    placeholder: 'She walks along a beach at sunset, smiles at the camera and says "What a beautiful evening." The camera follows her.' };

  // ---------------------------------------------------------------- the guides
  // when(files): files = { use: "reference" | "frames" | null, images: 0..2, video: true | false, still }.
  // still: true for an image (New image), where "What happens?" can be left empty.
  // stillTitle, stillDesc: the title and desc in New image, where they differ. noLook: the form's camera and
  // technical texts aren't offered nor sent.
  // A field with notStill isn't asked for an image. A field can start filled in (autofill, below): with
  // the description of the file `from` (0 the first image, "video" the video), or else, in New image,
  // with the text `still`; or with `start`, in both forms. `library`: as `from`, only for a library image.
  // build(f, ctx): f = the fields' texts; ctx = { frames, images }. `full`: much better at Full quality.
  const refs = (images, video) => (x) => x.use === "reference" && x.images === images && x.video === video;
  const LIST = [
    {
      id: "edit-image", title: "Edit image 1", desc: "The same image with the changes you ask for.",
      when: (x) => x.still && refs(1, false)(x), noLook: true, // it keeps the image's own
      fields: [{ id: "scene", from: 0, label: "Describe the scene in image 1", hint: "The image as it is now: who or what is in it, the place and the light.", long: true,
          placeholder: "a woman with long dark hair and a green dress, sitting by the window of a café" },
        { id: "change", label: "Which changes do you want to make?", hint: "Only what should be different. The rest stays as it is.", long: true,
          placeholder: "Her dress is red, and it's night outside the window." }],
      build: (f) => ({
        subjects: [`<Subject 1> is the content of <Picture 1>: ${phrase(f.scene)}.`, "<Picture 1> is the source image for the target edit."],
        summary: `[reference generation] The target is an edited version of <Picture 1>. ${sentence(f.change)} Everything else stays the same.`,
        retention: [`<Subject 1> (appears in [Shot 1]): partially_preserved - kept as in <Picture 1> except for these changes: ${phrase(f.change)}.`,
          "<Picture 1> (appears in [Shot 1]): partially_preserved - the people, objects, place, poses, light, style and framing that the changes don't mention are kept."],
        // As in "person": a description of several sentences doesn't fit inside this one.
        description: `[Shot 1] The scene is the one of <Picture 1>${/[.!?]\s/.test(phrase(f.scene)) ? "" : `, ${phrase(f.scene)}`}, with the same composition and framing, and with these changes. ${sentence(f.change)}`,
      }),
    },
    {
      id: "scene", title: "New scene with image 1", desc: "The person, animal or object of the image in a new video.",
      stillTitle: "New scene with character from image 1", stillDesc: "The person, animal or object of the image in a new image.",
      when: refs(1, false), fields: [{ ...WHO, library: 0 }, WHAT],
      build: (f) => ({
        subjects: [`<Subject 1> is the main subject of <Picture 1>: ${phrase(f.who)}.`],
        summary: `[reference generation] <Subject 1> appears in a new scene. ${sentence(f.action)}`,
        retention: ["<Subject 1> (appears in [Shot 1]): fully_preserved - the identity, look and clothes of <Picture 1>."],
        description: `[Shot 1] <Subject 1>, ${phrase(f.who)}, looks exactly as in <Picture 1>. ${sentence(f.action)}`,
      }),
    },
    {
      id: "person", title: "Replace the person in image 1 with image 2", desc: "The whole person: face, hair, body and clothes. The scene and the action of the first image are kept.",
      when: refs(2, false), full: true,
      fields: [{ id: "scene", notStill: true, label: "What is in image 1?", hint: "The place, the action and the framing.", placeholder: "a man riding a brown horse on a beach, seen from the side" },
        { ...WHO, id: "old", still: "the woman", label: "Who is replaced in image 1?", hint: "How they look, and where they are if there are more people.", placeholder: "the man with short grey hair and a red jacket" },
        { ...WHO, id: "who2", from: 1, still: "A woman.", label: "Who is in image 2?", hint: "Their whole look: face, hair, body and clothes. An image of the whole body works best.", placeholder: "a young woman with short black hair, a blue dress and white shoes" },
        { ...WHAT, from: 0, hint: "What the new person does, the camera, and what they say.", placeholder: "She gallops along the shore. The camera follows her." }],
      build: (f) => ({
        subjects: [`<Subject 1> is the person from <Picture 2>: ${phrase(f.who2)}.`,
          `<Subject 2> is the person in <Picture 1> who is replaced: ${phrase(f.old)}. Only their position, pose and action stay.`,
          `<Picture 1> is the starting image: ${phrase(f.scene) || "a scene"}.`],
        summary: `[reference generation] <Subject 1> completely replaces <Subject 2> in the scene of <Picture 1>, doing the same action. <Subject 2> does not appear. ${sentence(f.action)}`,
        retention: ["<Subject 1> (appears in [Shot 1]): fully_preserved - face, hair, body and clothes of <Picture 2>.",
          "<Subject 2> (appears in [Shot 1]): weak_reference - only the position, pose and action are kept; the face, hair, body and clothes are replaced.",
          "<Picture 1> (appears in [Shot 1]): partially_preserved - the place, objects, light and framing are kept; the person is replaced."],
        // For an image the scene isn't asked: "a scene" did best in the owner's tests (2026-12-25). A look of
        // several sentences doesn't fit inside this one: it's in the definitions already.
        description: `[Shot 1] The scene is the one of <Picture 1>, ${phrase(f.scene) || "a scene"}, with <Subject 1>${/[.!?]\s/.test(phrase(f.who2)) ? "" : `, ${phrase(f.who2)},`} in the position and pose of <Subject 2>. ${sentence(f.action)}`,
      }),
    },
    {
      id: "face", title: "Image 1 with the face of image 2", desc: "The scene, pose and clothes of the first image, with the person of the second.",
      off: true, // hidden for now; remove this line to offer it again
      when: refs(2, false), full: true,
      fields: [{ id: "scene", label: "What is in image 1?", hint: "The scene that is kept: pose, clothes and background.", placeholder: "a painted portrait of a seated woman in a dark dress, with folded hands, in front of a landscape" },
        { ...WHO, id: "who2", label: "Who is in image 2?", hint: "The face and hair to use.", placeholder: "a young woman with short black hair, a fringe, green eyes and freckles" },
        { ...WHAT, hint: "The movement, the camera, and what they say.", placeholder: "She smiles at the camera." }],
      build: (f) => ({
        subjects: [`<Subject 1> is the person from <Picture 2>: ${phrase(f.who2)}.`, `<Picture 1> is the starting image: ${phrase(f.scene)}.`],
        summary: `[reference generation] <Subject 1> takes the place of the person in <Picture 1>, in the same pose, clothes and setting. ${sentence(f.action)}`,
        retention: ["<Subject 1> (appears in [Shot 1]): fully_preserved - face and hair of <Picture 2>.",
          "<Picture 1> (appears in [Shot 1]): partially_preserved - pose, clothes and setting are kept; the face and hair are replaced."],
        description: `[Shot 1] <Subject 1>, ${phrase(f.who2)}, has the pose, the clothes and the setting of <Picture 1>: ${phrase(f.scene)}. ${sentence(f.action)}`,
      }),
    },
    {
      id: "motion", title: "Copy the movement", desc: "The character of image 1 moves like the person in the video.",
      when: (x) => x.use === "reference" && x.images > 0 && x.video,
      fields: [{ ...WHO, from: 0 }, { id: "move", label: "What movement is in video 1?", hint: "Every movement, in order.", long: true,
          placeholder: "raises both arms high, opens them wide to the sides, then squats down" },
        { id: "place", from: 1, label: "Where does it happen now?", labelTwo: "What place is in image 2?", placeholder: "a sunny meadow with flowers, full body, static camera" }],
      build: (f, { images }) => {
        const place = images > 1 ? `the place of <Picture 2>: ${phrase(f.place)}` : phrase(f.place);
        return {
          subjects: [`<Subject 1> is the character in <Picture 1>: ${phrase(f.who)}.`,
            `<Subject 2> is the movement of the person in <Video 1>: ${phrase(f.move)}.`,
            ...(images > 1 ? [`<Subject 3> is the place in <Picture 2>: ${phrase(f.place)}.`] : [])],
          summary: `[reference generation] <Subject 1> performs the movement of <Subject 2>. The setting is ${place}. The person of <Video 1> does not appear.`,
          retention: ["<Subject 1> (appears in [Shot 1]): fully_preserved - identity and clothes of <Picture 1>.",
            "<Subject 2> (appears in [Shot 1]): attribute_transfer - only the movement and its timing are applied to <Subject 1>.",
            ...(images > 1 ? ["<Subject 3> (appears in [Shot 1]): fully_preserved - the place, its elements and its light."] : [])],
          description: `[Shot 1] The setting is ${place}. <Subject 1>, ${phrase(f.who)}, makes these movements, with the timing of <Video 1>: ${phrase(f.move)}.`,
        };
      },
    },
    {
      id: "replace", title: "Replace the person in the video", desc: "The video stays the same, with the character of image 1 in it.",
      when: refs(1, true), full: true,
      fields: [{ ...WHO, from: 0 }, { ...WHO, id: "old", from: "video", label: "Who is replaced in video 1?", hint: "How they look in the video, and where they are.", placeholder: "the young woman with short black hair and a black top, sitting at the table" }],
      build: (f) => ({
        subjects: [`<Subject 1> is the character from <Picture 1>: ${phrase(f.who)}.`,
          `<Subject 2> is the person in <Video 1>: ${phrase(f.old)}. Their position, pose, motion and framing stay from <Video 1>.`,
          "<Video 1> is the source video for the target video edit."],
        summary: "[video editing] The target video is an edited version of <Video 1>. <Subject 2> is replaced by <Subject 1>, who has the face, hair and clothes of <Picture 1> and performs the same movements.",
        retention: ["<Subject 1> (appears in [Shot 1]): fully_preserved - face, hair and clothes of <Picture 1>.",
          "<Subject 2> (appears in [Shot 1]): weak_reference - only the pose, position and motion are kept; the face, hair and clothes are replaced.",
          "<Video 1> (whole-video structure): fully_preserved - background, light, timing and camera are kept."],
        description: `[Shot 1] <Subject 1>, ${phrase(f.who)}, is in the place, light and framing of <Video 1>, moving exactly as <Subject 2> does.`,
      }),
    },
    {
      id: "edit", title: "Change something in the video", desc: "The same video with one thing different: the style, the clothes, the background…",
      when: refs(0, true), full: true,
      fields: [{ id: "scene", from: "video", label: "What is in video 1?", placeholder: "a man in a white t-shirt dancing in an empty grey studio" },
        { id: "change", label: "What should change?", long: true, placeholder: "The studio becomes a snowy forest at night, lit by the moon." }],
      build: (f) => ({
        subjects: [`<Subject 1> is the content of <Video 1>: ${phrase(f.scene)}.`, "<Video 1> is the source video for the target video edit."],
        summary: `[video editing] The target video is an edited version of <Video 1>. ${sentence(f.change)} Everything else stays the same.`,
        retention: [`<Subject 1> (appears in [Shot 1]): partially_preserved - kept as in <Video 1> except for this change: ${phrase(f.change)}.`,
          "<Video 1> (whole-video structure): fully_preserved - movements, timing, framing and camera are kept."],
        description: `[Shot 1] The scene of <Video 1>, ${phrase(f.scene)}, with the same movements, timing and camera, and one change. ${sentence(f.change)}`,
      }),
    },
    {
      id: "continue", title: "Continue the video", desc: "A new video that starts where yours ends.",
      when: refs(0, true),
      fields: [{ id: "scene", label: "What is in video 1?", placeholder: "a man in a white t-shirt dancing in an empty grey studio" },
        { ...WHAT, label: "What happens next?", placeholder: "He stops, catches his breath and walks out of the frame. The camera stays still." }],
      build: (f) => ({
        subjects: [`<Subject 1> is the content of <Video 1>: ${phrase(f.scene)}.`, "<Video 1> is the source video that the target video continues."],
        summary: `[video continuation] The target video continues from the end of <Video 1>. ${sentence(f.action)}`,
        retention: ["<Subject 1> (appears in [Shot 1]): fully_preserved - the same people, clothes, place and light.",
          "<Video 1> (continuation starting point): fully_preserved - the target video starts from its final state."],
        description: `[Shot 1] The shot starts from the final state of <Video 1>, ${phrase(f.scene)}, with the same look, light and framing. ${sentence(f.action)}`,
      }),
    },
    {
      id: "reuse", title: "Reuse its movement, camera or style", desc: "A new scene that takes something from the video.",
      when: refs(0, true),
      fields: [{ id: "take", label: "What to take from video 1?", hint: "Describe it as it is in the video.", long: true, placeholder: "the dance: steps to the left, spins once and raises both arms" },
        { ...WHAT, label: "What is the new video?", placeholder: "A silver robot on a neon-lit stage makes the same dance. The camera stays still." }],
      build: (f) => ({
        subjects: [`<Subject 1> is what the target video takes from <Video 1>: ${phrase(f.take)}.`],
        summary: `[reference generation] A new scene that follows <Subject 1>. ${sentence(f.action)} The people and the place of <Video 1> do not appear.`,
        retention: ["<Subject 1> (appears in [Shot 1]): attribute_transfer - only this is taken from <Video 1> and applied to the new scene."],
        description: `[Shot 1] ${sentence(f.action)} It follows <Video 1> in this, with the same timing: ${phrase(f.take)}.`,
      }),
    },
    {
      id: "animate", title: "Bring the image to life", desc: "The video starts from the image as it is.",
      when: (x) => x.use === "frames" && x.images === 1,
      fields: [{ ...WHO, id: "scene", from: 0, label: "What is in the image?", hint: "", placeholder: "a young woman by a train window, at night, in the rain" },
        { ...WHAT, start: "Action continues", label: "What happens from there?", hint: "The movement, the camera, and what people say.", placeholder: "She lifts her eyes from the letter and looks at the lights outside. The camera moves slowly closer." }],
      base: (f) => ["For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.",
        `The shot begins from <Picture 1>, keeping its style, people, clothes, colours and layout: ${phrase(f.scene)}. ${sentence(f.action)}`],
    },
    {
      id: "between", title: "Go from one image to the other", desc: "The video starts at the first image and ends at the second.",
      when: (x) => x.use === "frames" && x.images === 2,
      fields: [{ ...WHAT, label: "What happens between the two?", hint: "The path from the first image to the last one: movement, changes and camera.",
        placeholder: "The dog turns around to face the other way while the camera moves closer." }],
      base: (f, { frames }) => [`How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the ${(frames / 24).toFixed(2)}-second mark of the target video.`,
        `A single continuous shot begins in the position and framing established by Picture 1. ${sentence(f.action)} It settles into the pose, spacing and composition established by Picture 2 at the end of the shot.`],
    },
    {
      id: "text", title: "Scene from a description", desc: "The whole video from your words.",
      when: (x) => !x.use,
      fields: [{ id: "scene", label: "Who or what is in it, and where?", placeholder: "a red fox in a snowy forest at dawn" },
        { ...WHAT, hint: "The movement, the camera, and what people say.", placeholder: "It walks between the trees, stops and looks at the camera. The camera follows it at ground level." },
        { id: "style", label: "What style?", optional: true, placeholder: "live-action, cinematic" }],
      base: (f) => ["", `${phrase(f.style) || "Live-action, cinematic"}. The scene shows ${phrase(f.scene)}. ${sentence(f.action)}`],
    },
  ];

  const isOptional = (field, files) => !!(field.optional || (files.still && field.id === "action"));
  /** The fields a guide asks for with these files. */
  const fieldsFor = (g, files) => g.fields.filter((x) => !(x.notStill && files.still));

  /** What a request's target scene is, in the user's words: their own prompt, or the guide's field for
   * it. "" if they left it empty, or if the guide has none ("Replace the person in the video"). */
  const TARGET = { text: ["scene", "action"], motion: ["place"], edit: ["change"], "edit-image": ["scene", "change"] }; // the others: "What happens?"
  function targetScene({ prompt, guide, manual_prompt: manual }) {
    if (manual) return ""; // written for the model, maybe in its own format: it doesn't describe the scene to a user
    if (!guide) return clean(prompt);
    const texts = (TARGET[guide.task] || ["action"]).map((id) => clean(guide.fields[id])).filter(Boolean);
    return texts.length > 1 ? join(...texts.map(sentence)) : texts[0] || "";
  }

  /** The target scene of something made here, to describe it as a file of a new request: without the
   * names of the files it was made from ("the woman in image 1"), as there they'd be other files, and
   * not longer than a field. */
  function sceneAsFile(text) {
    const file = "<?\\b(?:image|picture|video)s?\\s*#?\\d+\\b>?(?:\\s*(?:,|and|&|or)\\s*<?(?:(?:image|picture|video)\\s*#?)?\\d+\\b>?)?";
    const t = clean(clean(text)
      .replace(new RegExp(`${file}(?=['’]s\\b)`, "gi"), "the subject")
      .replace(new RegExp(`\\s*\\b(?:(?:as|like) (?:in|on)|in|from|of|as|like)\\s+${file}`, "gi"), "")
      .replace(new RegExp(file, "gi"), "the subject"))
      .replace(/^[,;:\s]+/, "").replace(/^the subject/, "The subject");
    return t.length <= MAX_FIELD ? t : t.slice(0, MAX_FIELD + 1).replace(/\s+\S*$/, "").slice(0, MAX_FIELD);
  }

  /** The texts a guide's fields start with, by field. described: the files with a description, as
   * { file: 0 | 1 | "video", name, text, own }. It goes in the field that asks about that file (`from`; `library`, only for a library image);
   * without one, a file of the user's own, or made by them here (`own`), goes in the target scene's, "What happens?". */
  function startTexts(g, files, described) {
    const fields = fieldsFor(g, files);
    return Object.fromEntries(fields.map((x) => {
      const given = described.filter((d) => d.text && (x.from === d.file || (x.library === d.file && !d.own)
        || (x.id === "action" && d.own && !fields.some((y) => y.from === d.file))));
      // Two in one field: each with its file's name, and room for both.
      const text = given.length < 2 ? given[0]?.text
        : given.map((d) => `${d.name}: ${d.text.slice(0, Math.floor(MAX_FIELD / given.length) - d.name.length - 3)}`).join(" ");
      return [x.id, text || (files.still && x.still) || x.start || ""];
    }));
  }

  const find = (id) => LIST.find((g) => g.id === id && !g.off) || null;

  return {
    MAX_FIELD,
    FRAMING,
    /** The guides for the files given: { use, images, video }. */
    available: (files) => LIST.filter((g) => !g.off && g.when(files)),
    /** A field's label, which can depend on how many images there are. */
    label: (field, images) => (images > 1 && field.labelTwo) || field.label,
    find,
    fieldsFor,
    isOptional,
    targetScene,
    sceneAsFile,

    /** Writes the start texts in a form's fields ({ fields, auto }; auto: what this wrote), and follows the
     * files as they change. What the user wrote stays, and so does a field they emptied, until its text changes. */
    autofill(form, g, files, described) {
      for (const [id, text] of Object.entries(startTexts(g, files, described))) {
        const now = form.fields[id] || "", auto = form.auto[id] || "";
        if (now === auto || (!now && text !== auto)) form.fields[id] = text;
        form.auto[id] = text;
      }
    },

    /** A warning to show with a field, or null: with references, users tend to leave what happens
     * almost empty, as if the files said it. Not with a first frame, where the image is the start. */
    warning: (field, files) => (field.id !== "action" || files.use !== "reference" ? null
      : `Describe the ${files.still ? "image" : "video"} you want in detail, even though you're sending a reference: the model needs both. ` +
        "If writing in English is a problem, write it in your language and use an external translator, such as DeepL or Google Translate."),

    /** What is wrong with a guide's fields, as a message for the user; null if nothing. */
    problem(id, fields, files) {
      const g = find(id);
      if (!g || !g.when(files)) return "That option doesn't go with these files. Please choose another.";
      for (const x of fieldsFor(g, files)) {
        const text = clean(fields?.[x.id]);
        if (!text && !isOptional(x, files)) return `Please fill in “${this.label(x, files.images)}”.`;
        if (text.length > MAX_FIELD) return `“${this.label(x, files.images)}” is too long (${MAX_FIELD} characters at most).`;
      }
      return null;
    },

    /** Only the fields the guide asks for with these files, trimmed. */
    pick: (id, fields, files) => Object.fromEntries(fieldsFor(find(id), files).map((x) => [x.id, clean(fields[x.id])]).filter(([, t]) => t)),

    /** The prompt for the model. ctx: { images, frames, audio, look }; look: the form's camera and
     * technical texts, added to the description of the shot. tag: turns the "image 1" that users
     * write into the model's names (tagFiles). */
    build(id, fields, { images, frames, audio = "", look = "" }, tag = (t) => t) {
      const g = find(id);
      const f = Object.fromEntries(g.fields.map((x) => [x.id, tag(clean(fields[x.id]))]));
      const add = (description) => join(clean(description), sentence(tag(look)));
      if (g.base) {
        const [first, description] = g.base(f, { images, frames });
        return basePrompt(first, add(description), tag(audio));
      }
      const p = g.build(f, { images, frames });
      return refPrompt({ ...p, summary: clean(p.summary), description: add(p.description) }, tag(audio));
    },

    /** The camera text (`camera_prompt`): the user's angle, which can be empty, and the framing chosen. */
    camera: (angle, framing) => join(sentence(angle), FRAMING[framing].prompt),

    /** The camera and technical texts as one, for build()'s `look`. */
    look: (camera, technical) => join(sentence(camera), sentence(technical)),

    tagFiles,
    loneSent,
    loneShown,

    /** The prompt exactly as the model gets it, for videos and images: the backend sends it, and the
     * forms show it (Advanced settings). guide: { task, fields }, or null with the user's own `prompt`;
     * images: how many; video: whether there is a reference video. manual: `prompt` is the form's manual
     * prompt, sent as it is. */
    modelPrompt({ prompt, manual = false, guide, camera, technical, audio = "", images, video = false, frames }) {
      if (manual) return prompt;
      const tag = (text) => tagFiles(text, images, video);
      const look = this.look(camera, technical);
      return guide ? this.build(guide.task, guide.fields, { images, frames, audio, look }, tag)
        : tag(fullPrompt(fullPrompt(prompt, look), audio));
    },

    /** In the user's words, to show with the request. still: for an image. */
    describe: (id, fields, still = false) => `${(still && find(id).stillTitle) || find(id).title}: ${find(id).fields.map((x) => phrase(fields[x.id])).filter(Boolean).join(" · ")}`,
  };
})();
