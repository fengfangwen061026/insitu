const IRREGULAR: Record<string, string> = Object.assign(Object.create(null), {
  am: 'be', are: 'be', is: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  went: 'go', gone: 'go', going: 'go', goes: 'go', did: 'do', done: 'do', does: 'do',
  had: 'have', has: 'have', having: 'have', made: 'make', making: 'make',
  took: 'take', taken: 'take', takes: 'take', taking: 'take', gave: 'give', given: 'give',
  saw: 'see', seen: 'see', came: 'come', come: 'come', ran: 'run', run: 'run',
  began: 'begin', begun: 'begin', became: 'become', become: 'become', brought: 'bring',
  bought: 'buy', caught: 'catch', taught: 'teach', thought: 'think', knew: 'know', known: 'know',
  wrote: 'write', written: 'write', read: 'read', spoke: 'speak', spoken: 'speak',
  broke: 'break', broken: 'break', chose: 'choose', chosen: 'choose', drove: 'drive', driven: 'drive',
  ate: 'eat', eaten: 'eat', fell: 'fall', fallen: 'fall', flew: 'fly', flown: 'fly',
  forgot: 'forget', forgotten: 'forget', forgave: 'forgive', forgiven: 'forgive',
  grew: 'grow', grown: 'grow', hid: 'hide', hidden: 'hide', held: 'hold',
  kept: 'keep', left: 'leave', lost: 'lose', paid: 'pay', put: 'put', sent: 'send',
  sold: 'sell', sat: 'sit', slept: 'sleep', spent: 'spend', stood: 'stand',
  swam: 'swim', swum: 'swim', told: 'tell', understood: 'understand', wore: 'wear', worn: 'wear',
  won: 'win', built: 'build', cut: 'cut', hit: 'hit', hurt: 'hurt', let: 'let', set: 'set',
  shut: 'shut', spread: 'spread', cost: 'cost', burst: 'burst', dealt: 'deal',
  felt: 'feel', found: 'find', heard: 'hear', led: 'lead', meant: 'mean', met: 'meet',
  learned: 'learn', learnt: 'learn', dreamed: 'dream', dreamt: 'dream',
  children: 'child', men: 'man', women: 'woman', people: 'person', mice: 'mouse', teeth: 'tooth',
  feet: 'foot', geese: 'goose', oxen: 'ox', data: 'datum', criteria: 'criterion', phenomena: 'phenomenon',
  analyses: 'analysis', theses: 'thesis', indices: 'index', matrices: 'matrix', vertices: 'vertex',
  hypotheses: 'hypothesis', diagnoses: 'diagnosis', crises: 'crisis', bases: 'basis',
  axes: 'axis', media: 'medium', curricula: 'curriculum', formulae: 'formula', appendices: 'appendix',
  larvae: 'larva', stimuli: 'stimulus', radii: 'radius', nuclei: 'nucleus', alumni: 'alumnus',
  technologies: 'technology', methodologies: 'methodology', probabilities: 'probability',
  embeddings: 'embedding', transformers: 'transformer', datasets: 'dataset', benchmarks: 'benchmark',
  models: 'model', tokens: 'token', networks: 'network', mechanisms: 'mechanism',
  objectives: 'objective', constraints: 'constraint', variables: 'variable',
  approximates: 'approximate', approximated: 'approximate', approximating: 'approximate',
  generalized: 'generalize', generalizes: 'generalize', generalizing: 'generalize',
  optimized: 'optimize', optimizing: 'optimize', optimizes: 'optimize'
})

function normalize(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[’']/g, "'")
    .replace(/^[^a-z]+|[^a-z]+$/gi, '')
    .toLowerCase()
}

function addCandidate(result: string[], word: string): void {
  if (word && !result.includes(word)) result.push(word)
}

/** 返回原词优先、词根随后的一组英文候选词元。 */
export function lemmatize(rawWord: string): string[] {
  const word = normalize(rawWord)
  if (!word) return []
  const result: string[] = []
  addCandidate(result, word)
  if (IRREGULAR[word]) addCandidate(result, IRREGULAR[word])

  if (word.includes('-')) addCandidate(result, word.replace(/-/g, ''))

  const addSuffix = (suffix: string, replacement: string): void => {
    if (word.endsWith(suffix) && word.length > suffix.length + 2) {
      addCandidate(result, word.slice(0, -suffix.length) + replacement)
    }
  }

  if (word.endsWith('ies')) addSuffix('ies', 'y')
  if (word.endsWith('ied')) addSuffix('ied', 'y')
  if (word.endsWith('ves')) {
    addSuffix('ves', 'f')
    addSuffix('ves', 'fe')
  }
  if (word.endsWith('es')) {
    addSuffix('es', '')
    addSuffix('es', 'e')
  }
  if (word.endsWith('s') && !word.endsWith('ss')) addSuffix('s', '')

  const inflection = (suffix: string, replacement: string): void => {
    if (!word.endsWith(suffix) || word.length <= suffix.length + 2) return
    let stem = word.slice(0, -suffix.length) + replacement
    // running/stopped/controlled -> run/stop/control
    if (replacement === '' && /(bb|dd|ff|gg|mm|nn|pp|rr|tt)$/.test(stem)) stem = stem.slice(0, -1)
    addCandidate(result, stem)
    if (replacement === '' && /[^aeiou][aeiou][^aeiou]$/.test(stem)) addCandidate(result, `${stem}e`)
  }

  inflection('ing', '')
  inflection('ed', '')
  inflection('er', '')
  inflection('est', '')
  if (word.endsWith('er')) inflection('er', 'e')
  if (word.endsWith('est')) inflection('est', 'e')
  return result
}
