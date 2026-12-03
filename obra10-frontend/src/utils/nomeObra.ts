/** Nome de obra comparado sem acento, caixa ou pontuação. */
export function normalizarNomeObra(nome: string): string {
  return String(nome || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** "Condomínio gramado" e "Condomínio gramado fiori" — mesmo canteiro com nome incompleto. */
export function nomesSaoVersaoCurtaOuLonga(a: string, b: string): boolean {
  const na = normalizarNomeObra(a);
  const nb = normalizarNomeObra(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [curta, longa] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (curta.replace(/\s/g, '').length < 6) return false;
  return longa.startsWith(`${curta} `);
}

export function obraComMesmoNome<T extends { nome: string }>(
  obras: T[],
  nome: string,
): T | undefined {
  const chave = normalizarNomeObra(nome);
  if (!chave) return undefined;
  return obras.find((obra) => normalizarNomeObra(obra.nome) === chave);
}

export function obraComNomeParecido<T extends { nome: string }>(
  obras: T[],
  nome: string,
): T | undefined {
  return (
    obraComMesmoNome(obras, nome) ||
    obras.find((obra) => nomesSaoVersaoCurtaOuLonga(obra.nome, nome))
  );
}

export function agruparObrasNomeParecido<T extends { id: string; nome: string }>(
  obras: T[],
): T[][] {
  const items = obras.filter((obra) => normalizarNomeObra(obra.nome));
  const parent = items.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  const union = (a: number, b: number) => {
    const pa = find(a);
    const pb = find(b);
    if (pa !== pb) parent[pa] = pb;
  };
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (nomesSaoVersaoCurtaOuLonga(items[i].nome, items[j].nome)) union(i, j);
    }
  }
  const grupos = new Map<number, T[]>();
  for (let i = 0; i < items.length; i++) {
    const raiz = find(i);
    const grupo = grupos.get(raiz);
    if (grupo) grupo.push(items[i]);
    else grupos.set(raiz, [items[i]]);
  }
  return [...grupos.values()].filter((grupo) => grupo.length > 1);
}
