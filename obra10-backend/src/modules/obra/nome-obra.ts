/** Nome de obra comparado sem acento, caixa ou pontuação. */

export type ObraDuplicata = {
  id: string;
  empresaId: string;
  nome: string;
  createdAt: Date;
  rdos: number;
  anexos: number;
  funcionarios: number;
  treinamentos: number;
  alocacoes: number;
};

export function normalizarNomeObra(nome: string): string {
  return String(nome || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Mesmo canteiro com nome incompleto vs completo:
 * "Condomínio gramado" e "Condomínio gramado fiori".
 * Não junta "Bloco A" com "Bloco A2" (não há espaço após o prefixo).
 */
export function nomesSaoVersaoCurtaOuLonga(a: string, b: string): boolean {
  const na = normalizarNomeObra(a);
  const nb = normalizarNomeObra(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [curta, longa] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (curta.replace(/\s/g, '').length < 6) return false;
  return longa.startsWith(`${curta} `);
}

export function conteudoObra(obra: ObraDuplicata): number {
  return (
    obra.rdos +
    obra.anexos +
    obra.funcionarios +
    obra.treinamentos +
    obra.alocacoes
  );
}

function agruparObrasParecidas(obras: ObraDuplicata[]): ObraDuplicata[][] {
  const parent = obras.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  const union = (a: number, b: number) => {
    const pa = find(a);
    const pb = find(b);
    if (pa !== pb) parent[pa] = pb;
  };
  for (let i = 0; i < obras.length; i++) {
    for (let j = i + 1; j < obras.length; j++) {
      if (obras[i].empresaId !== obras[j].empresaId) continue;
      if (nomesSaoVersaoCurtaOuLonga(obras[i].nome, obras[j].nome)) {
        union(i, j);
      }
    }
  }
  const grupos = new Map<number, ObraDuplicata[]>();
  for (let i = 0; i < obras.length; i++) {
    const raiz = find(i);
    const grupo = grupos.get(raiz);
    if (grupo) grupo.push(obras[i]);
    else grupos.set(raiz, [obras[i]]);
  }
  return [...grupos.values()];
}

/**
 * Duplicatas do mesmo canteiro (nome igual, acento, ou versão curta/longa):
 * exclui as vazias quando alguma irmã tem conteúdo; se todas estão vazias,
 * fica a de nome mais completo (ou a mais antiga se o nome for o mesmo).
 */
export function idsDuplicatasVaziasParaExcluir(
  obras: ObraDuplicata[],
): string[] {
  const excluir: string[] = [];
  for (const grupo of agruparObrasParecidas(obras)) {
    if (grupo.length < 2) continue;
    const comConteudo = grupo.filter((obra) => conteudoObra(obra) > 0);
    const vazias = grupo.filter((obra) => conteudoObra(obra) === 0);
    if (comConteudo.length >= 1) {
      excluir.push(...vazias.map((obra) => obra.id));
      continue;
    }
    const ordenadas = [...grupo].sort((a, b) => {
      const la = normalizarNomeObra(a.nome).length;
      const lb = normalizarNomeObra(b.nome).length;
      if (lb !== la) return lb - la;
      const porData = a.createdAt.getTime() - b.createdAt.getTime();
      return porData !== 0 ? porData : a.id.localeCompare(b.id);
    });
    excluir.push(...ordenadas.slice(1).map((obra) => obra.id));
  }
  return excluir;
}
