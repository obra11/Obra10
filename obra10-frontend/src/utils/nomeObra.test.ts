import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  agruparObrasNomeParecido,
  nomesSaoVersaoCurtaOuLonga,
  normalizarNomeObra,
  obraComMesmoNome,
  obraComNomeParecido,
} from './nomeObra.ts';

describe('normalizarNomeObra', () => {
  it('trata Condominio e Condomínio como o mesmo nome', () => {
    assert.equal(normalizarNomeObra('Condominio Bosque Azul'), 'condominio bosque azul');
    assert.equal(normalizarNomeObra('Condomínio bosque azul'), 'condominio bosque azul');
  });
});

describe('obraComMesmoNome', () => {
  it('acha a obra já cadastrada mesmo com acento diferente', () => {
    const existente = obraComMesmoNome(
      [{ id: '1', nome: 'Condominio Bosque Azul' }],
      'Condomínio bosque azul',
    );
    assert.equal(existente?.id, '1');
  });
});

describe('nomesSaoVersaoCurtaOuLonga', () => {
  it('junta Condomínio gramado e Condomínio gramado fiori', () => {
    assert.equal(
      nomesSaoVersaoCurtaOuLonga('Condomínio gramado', 'Condomínio gramado fiori'),
      true,
    );
  });

  it('não junta Bloco A e Bloco A2', () => {
    assert.equal(nomesSaoVersaoCurtaOuLonga('Bloco A', 'Bloco A2'), false);
  });
});

describe('obraComNomeParecido', () => {
  it('acha a versão curta quando o usuário digita o nome completo', () => {
    const existente = obraComNomeParecido(
      [{ id: '1', nome: 'Condomínio gramado' }],
      'Condomínio gramado fiori',
    );
    assert.equal(existente?.id, '1');
  });
});

describe('agruparObrasNomeParecido', () => {
  it('agrupa a curta com a longa', () => {
    const grupos = agruparObrasNomeParecido([
      { id: '1', nome: 'Condomínio gramado fiori' },
      { id: '2', nome: 'Condomínio gramado' },
      { id: '3', nome: 'Outra' },
    ]);
    assert.equal(grupos.length, 1);
    assert.deepEqual(grupos[0].map((o) => o.id).sort(), ['1', '2']);
  });
});
