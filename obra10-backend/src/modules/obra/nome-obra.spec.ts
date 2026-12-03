import {
  idsDuplicatasVaziasParaExcluir,
  nomesSaoVersaoCurtaOuLonga,
  normalizarNomeObra,
  type ObraDuplicata,
} from './nome-obra';

function obra(
  partial: Partial<ObraDuplicata> & Pick<ObraDuplicata, 'id' | 'nome'>,
): ObraDuplicata {
  return {
    empresaId: 'estrutural',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    rdos: 0,
    anexos: 0,
    funcionarios: 0,
    treinamentos: 0,
    alocacoes: 0,
    ...partial,
  };
}

describe('normalizarNomeObra', () => {
  it('trata Condominio e Condomínio como o mesmo nome', () => {
    expect(normalizarNomeObra('Condominio Bosque Azul')).toBe(
      'condominio bosque azul',
    );
    expect(normalizarNomeObra('Condomínio bosque azul')).toBe(
      'condominio bosque azul',
    );
  });

  it('ignora espaços e pontuação extra', () => {
    expect(normalizarNomeObra('  Condomínio   Bosque-Azul  ')).toBe(
      'condominio bosque azul',
    );
  });
});

describe('idsDuplicatasVaziasParaExcluir', () => {
  it('apaga a vazia e mantém a que tem RDO', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({
        id: 'com-rdo',
        nome: 'Condominio Bosque Azul',
        rdos: 4,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      }),
      obra({
        id: 'vazia',
        nome: 'Condomínio bosque azul',
        createdAt: new Date('2026-11-27T12:00:00.000Z'),
      }),
    ]);
    expect(ids).toEqual(['vazia']);
  });

  it('se as duas estão vazias, mantém a mais antiga', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({
        id: 'nova',
        nome: 'Condomínio bosque azul',
        createdAt: new Date('2026-11-27T12:00:00.000Z'),
      }),
      obra({
        id: 'antiga',
        nome: 'Condominio Bosque Azul',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      }),
    ]);
    expect(ids).toEqual(['nova']);
  });

  it('não apaga obras de empresas diferentes nem nomes distintos', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({
        id: 'a',
        empresaId: 'e1',
        nome: 'Bosque Azul',
        rdos: 1,
      }),
      obra({
        id: 'b',
        empresaId: 'e2',
        nome: 'Bosque Azul',
      }),
      obra({ id: 'c', nome: 'Outra Obra' }),
    ]);
    expect(ids).toEqual([]);
  });

  it('não apaga duplicata que também tem conteúdo', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({ id: 'a', nome: 'Bosque Azul', rdos: 2 }),
      obra({ id: 'b', nome: 'Bosque Azul', anexos: 1 }),
    ]);
    expect(ids).toEqual([]);
  });

  it('apaga Gramado vazia quando já existe Gramado Fiori com RDO', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({
        id: 'fiori',
        nome: 'Condomínio gramado fiori',
        rdos: 3,
      }),
      obra({
        id: 'curta',
        nome: 'Condomínio gramado',
      }),
    ]);
    expect(ids).toEqual(['curta']);
  });

  it('se as duas versões curta/longa estão vazias, fica o nome mais completo', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({
        id: 'curta',
        nome: 'Condomínio gramado',
        createdAt: new Date('2026-12-03T09:00:00.000Z'),
      }),
      obra({
        id: 'fiori',
        nome: 'Condomínio gramado fiori',
        createdAt: new Date('2026-12-03T09:05:00.000Z'),
      }),
    ]);
    expect(ids).toEqual(['curta']);
  });

  it('não junta Bloco A com Bloco A2', () => {
    const ids = idsDuplicatasVaziasParaExcluir([
      obra({ id: 'a', nome: 'Bloco A', rdos: 1 }),
      obra({ id: 'a2', nome: 'Bloco A2' }),
    ]);
    expect(ids).toEqual([]);
  });
});

describe('nomesSaoVersaoCurtaOuLonga', () => {
  it('reconhece Condomínio gramado e Condomínio gramado fiori', () => {
    expect(
      nomesSaoVersaoCurtaOuLonga(
        'Condomínio gramado',
        'Condomínio gramado fiori',
      ),
    ).toBe(true);
  });

  it('não trata Bloco A e Bloco A2 como o mesmo canteiro', () => {
    expect(nomesSaoVersaoCurtaOuLonga('Bloco A', 'Bloco A2')).toBe(false);
  });
});
