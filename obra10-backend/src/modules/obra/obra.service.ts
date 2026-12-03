import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { perfilGlobalToObraNomeInterno } from '../../core/capabilities/obra-perfil';
import { CapabilitiesService } from '../../core/capabilities/capabilities.service';
import { mergePermissoesObra, podeReceberAprovacao } from '../../core/capabilities/role-capabilities';
import { mesclarOrdemObras } from './ordem-obras';
import {
  idsDuplicatasVaziasParaExcluir,
  nomesSaoVersaoCurtaOuLonga,
  normalizarNomeObra,
} from './nome-obra';

type AtividadePendentePainel = {
  descricao: string;
  responsavel: string;
  empresa: string;
  status: 'pendente' | 'finalizada';
};

function textoLimpo(valor: unknown): string {
  return String(valor || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function statusPendencia(raw: unknown): 'pendente' | 'finalizada' {
  const valor = String(raw || '').toLowerCase();
  if (valor === 'finalizada' || valor === 'executada' || valor === 'concluida' || valor === 'concluída') {
    return 'finalizada';
  }
  return 'pendente';
}

function parseAtividadesPendentesPainel(raw: unknown): AtividadePendentePainel[] {
  const montar = (item: any): AtividadePendentePainel =>
    typeof item === 'string'
      ? { descricao: textoLimpo(item), responsavel: '', empresa: '', status: 'pendente' }
      : {
          descricao: textoLimpo(item?.descricao),
          responsavel: textoLimpo(item?.responsavel),
          empresa: textoLimpo(item?.empresa),
          status: statusPendencia(item?.status),
        };
  if (typeof raw === 'string') {
    return raw
      .split(/\r?\n/)
      .map((line) => textoLimpo(line).replace(/^[-*•\d.]+\s*/, '').trim())
      .filter(Boolean)
      .map((descricao) => montar(descricao));
  }
  if (!Array.isArray(raw)) return [];
  return raw.map(montar).filter((item) => item.descricao && item.status !== 'finalizada');
}

/** Null quando o diário não tem o campo. Lista vazia quando o campo existe e não há pendência. */
function pendenciasDoDiario(dadosExtras: unknown): AtividadePendentePainel[] | null {
  if (!dadosExtras || typeof dadosExtras !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(dadosExtras, 'atividadesPendentes')) {
    return null;
  }
  return parseAtividadesPendentesPainel(
    (dadosExtras as { atividadesPendentes?: unknown }).atividadesPendentes,
  );
}

function agruparPorResponsavel(itens: AtividadePendentePainel[]) {
  const ordem: string[] = [];
  const mapa = new Map<string, { responsavel: string; empresa: string; itens: string[] }>();
  for (const item of itens) {
    const responsavel = item.responsavel || 'Sem responsável';
    const empresa = item.empresa || '';
    const chave = `${responsavel}\n${empresa}`;
    const grupo = mapa.get(chave);
    if (!grupo) {
      mapa.set(chave, { responsavel, empresa, itens: [item.descricao] });
      ordem.push(chave);
      continue;
    }
    grupo.itens.push(item.descricao);
  }
  return ordem.map((chave) => mapa.get(chave)!);
}

@Injectable()
export class ObraService implements OnModuleInit {
  private readonly logger = new Logger(ObraService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly capabilities: CapabilitiesService,
  ) {}

  async onModuleInit() {
    try {
      const n = await this.limparDuplicatasVazias();
      if (n > 0) {
        this.logger.warn(
          `Excluí ${n} obra(s) duplicada(s) vazia(s) (mesmo nome, sem RDO/anexo/RH).`,
        );
      }
    } catch (err) {
      this.logger.error('Falha ao limpar obras duplicadas vazias', err as Error);
    }
  }

  /** Garante um registro em `perfis` pelo nomeInterno (cria se não existir). */
  private async ensurePerfil(nomeInterno: string) {
    let perfil = await this.prisma.perfil.findUnique({
      where: { nomeInterno },
    });
    if (perfil) return perfil;
    try {
      return await this.prisma.perfil.create({ data: { nomeInterno } });
    } catch {
      await this.prisma.$executeRawUnsafe(
        `SELECT setval('perfis_id_seq', COALESCE((SELECT MAX(id)+1 FROM perfis), 1), false);`,
      );
      return this.prisma.perfil.create({ data: { nomeInterno } });
    }
  }

  async listarObrasDoUsuario(usuarioId: string) {
    const usuario = await this.prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: { empresaId: true },
    });
    if (usuario?.empresaId) {
      try {
        await this.limparDuplicatasVazias(usuario.empresaId);
      } catch (err) {
        this.logger.error(
          'Falha ao limpar obras duplicadas vazias na listagem',
          err as Error,
        );
      }
    }

    // Busca as obras ATIVAS nas quais o usuário tem um perfil
    const obras = await this.prisma.obra.findMany({
      where: {
        deletedAt: null,
        status: { not: 'INATIVA' },
        userObraRole: {
          some: { usuarioId },
        },
      },
      orderBy: [{ ordemExibicao: 'asc' }, { createdAt: 'asc' }],
      include: {
        userObraRole: {
          where: { usuarioId },
          include: { perfil: true },
        },
      },
    });

    // Retorna no formato legado que o AuthContext mapeia perfeitamente:
    return obras.map((obra) => {
      const role = obra.userObraRole[0];
      return {
        id: role.id,
        usuarioId: role.usuarioId,
        obraId: role.obraId,
        perfilId: role.perfilId,
        perfil: role.perfil,
        obra: {
          id: obra.id,
          empresaId: obra.empresaId,
          nome: obra.nome,
          endereco: obra.endereco,
          status: obra.status,
          imageUrl: obra.imageUrl,
          createdAt: obra.createdAt,
        },
      };
    });
  }

  async criarObra(
    empresaId: string,
    usuarioId: string,
    data: { nome: string; endereco?: string; confirmarNomeParecido?: boolean },
  ) {
    const empresa = await this.prisma.empresa.findUnique({
      where: { id: empresaId },
      select: { limiteObras: true },
    });
    if (!empresa) {
      throw new BadRequestException('Empresa não encontrada.');
    }

    // null = ilimitado; senão conta obras não excluídas
    if (empresa.limiteObras != null) {
      const totalObras = await this.prisma.obra.count({
        where: { empresaId, deletedAt: null },
      });
      if (totalObras >= empresa.limiteObras) {
        throw new BadRequestException(
          `Limite do pacote atingido (${empresa.limiteObras} obra${empresa.limiteObras === 1 ? '' : 's'}). Faça upgrade do plano para cadastrar mais obras.`,
        );
      }
    }

    const nome = data.nome.trim().replace(/\s+/g, ' ');
    if (!nome) throw new BadRequestException('Informe o nome da obra.');
    const endereco = data.endereco?.trim() || null;
    const nomeNormalizado = normalizarNomeObra(nome);
    if (!nomeNormalizado) throw new BadRequestException('Informe o nome da obra.');

    // 1. Garante que o perfil ENGENHEIRO existe (FORA da transação para não abortar em caso de erro de constraint)
    const perfil = await this.ensurePerfil('ENGENHEIRO');

    // 2. Toque duplo, acento, ou nome curto vs longo ("Gramado" / "Gramado Fiori").
    // Trava a empresa inteira: o lock por nome deixava "gramado" e "gramado fiori" passarem juntos.
    const chaveEmpresa = `obra-create:${empresaId}`;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chaveEmpresa}))`;
      const vivas = await tx.obra.findMany({
        where: { empresaId, deletedAt: null },
        select: { id: true, nome: true },
      });
      const existente = vivas.find(
        (obra) => normalizarNomeObra(obra.nome) === nomeNormalizado,
      );
      if (existente) {
        return tx.obra.findUniqueOrThrow({ where: { id: existente.id } });
      }
      const parecida = vivas.find((obra) =>
        nomesSaoVersaoCurtaOuLonga(obra.nome, nome),
      );
      if (parecida && !data.confirmarNomeParecido) {
        throw new BadRequestException(
          `Já existe a obra «${parecida.nome}». «${nome}» parece a mesma (nome mais curto ou mais longo). Abra a existente. Se for outro canteiro, confirme o cadastro.`,
        );
      }

      const agg = await tx.obra.aggregate({
        where: { empresaId, deletedAt: null },
        _max: { ordemExibicao: true },
      });

      const obra = await tx.obra.create({
        data: {
          empresaId,
          nome,
          endereco,
          status: 'ATIVA',
          ordemExibicao: (agg._max.ordemExibicao ?? -1) + 1,
        },
      });

      await tx.userObraRole.create({
        data: {
          usuarioId,
          obraId: obra.id,
          perfilId: perfil.id, // perfil já está garantido aqui
        },
      });

      return obra;
    });
  }

  async limparDuplicatasVazias(empresaId?: string): Promise<number> {
    const obras = await this.prisma.obra.findMany({
      where: { deletedAt: null, ...(empresaId ? { empresaId } : {}) },
      select: {
        id: true,
        empresaId: true,
        nome: true,
        createdAt: true,
        _count: {
          select: {
            rdos: { where: { deletedAt: null } },
            anexos: { where: { deletedAt: null } },
            funcionarios: { where: { deletedAt: null } },
            treinamentos: { where: { deletedAt: null } },
            alocacoes: { where: { deletedAt: null } },
          },
        },
      },
    });
    const ids = idsDuplicatasVaziasParaExcluir(
      obras.map((obra) => ({
        id: obra.id,
        empresaId: obra.empresaId,
        nome: obra.nome,
        createdAt: obra.createdAt,
        rdos: obra._count.rdos,
        anexos: obra._count.anexos,
        funcionarios: obra._count.funcionarios,
        treinamentos: obra._count.treinamentos,
        alocacoes: obra._count.alocacoes,
      })),
    );
    if (!ids.length) return 0;
    const result = await this.prisma.obra.updateMany({
      where: { id: { in: ids }, deletedAt: null },
      data: { deletedAt: new Date(), status: 'EXCLUIDA' },
    });
    return result.count;
  }

  async reordenarObras(empresaId: string, ids: string[]) {
    const unique = [...new Set((ids || []).filter(Boolean))];
    if (unique.length === 0) {
      throw new BadRequestException('Informe as obras na nova ordem.');
    }

    const atuais = await this.prisma.obra.findMany({
      where: { empresaId, deletedAt: null },
      select: { id: true },
      orderBy: [{ ordemExibicao: 'asc' }, { createdAt: 'asc' }],
    });
    const atuaisIds = atuais.map((o) => o.id);
    const conhecidas = new Set(atuaisIds);
    if (unique.some((id) => !conhecidas.has(id))) {
      throw new BadRequestException(
        'Uma ou mais obras não pertencem a esta empresa.',
      );
    }

    const merged = mesclarOrdemObras(atuaisIds, unique);
    await this.prisma.$transaction(
      merged.map((id, index) =>
        this.prisma.obra.update({
          where: { id },
          data: { ordemExibicao: index },
        }),
      ),
    );
    return { ok: true, ids: merged };
  }

  async excluirObra(id: string, empresaId: string, userId: string) {
    // Soft delete
    if (!id) throw new Error('ID não fornecido');
    const obra = await this.prisma.obra.findFirst({ where: { id, empresaId } });
    if (!obra)
      throw new Error('Obra não encontrada ou não pertence a esta empresa.');
    if (obra.deletedAt) return obra;

    const user = await this.prisma.usuario.findUnique({
      where: { id: userId },
    });

    const deletedObra = await this.prisma.obra.update({
      where: { id },
      data: { deletedAt: new Date(), status: 'EXCLUIDA' },
    });

    if (user) {
      try {
        await this.emailService.enviarConfirmacaoExcluirObra(
          user.email,
          user.nome,
          obra.nome,
        );
      } catch (err) {
        console.error('Erro ao enviar e-mail de confirmação de exclusão:', err);
      }
    }

    return deletedObra;
  }

  async editarObra(
    id: string,
    empresaId: string,
    data: { nome?: string; endereco?: string; status?: string },
  ) {
    if (!id) throw new Error('ID não fornecido');
    const obra = await this.prisma.obra.findFirst({ where: { id, empresaId } });
    if (!obra)
      throw new Error('Obra não encontrada ou não pertence a esta empresa.');

    const nome = data.nome?.trim().replace(/\s+/g, ' ');
    if (nome) {
      const nomeNormalizado = normalizarNomeObra(nome);
      const irmas = await this.prisma.obra.findMany({
        where: { empresaId, deletedAt: null, id: { not: id } },
        select: { nome: true },
      });
      const colisao = irmas.find(
        (outra) =>
          normalizarNomeObra(outra.nome) === nomeNormalizado ||
          nomesSaoVersaoCurtaOuLonga(outra.nome, nome),
      );
      if (colisao) {
        throw new BadRequestException(
          `Já existe a obra «${colisao.nome}» nesta empresa.`,
        );
      }
    }

    return this.prisma.obra.update({
      where: { id },
      data: {
        ...(nome && { nome }),
        ...(data.endereco !== undefined && { endereco: data.endereco }),
        ...(data.status && { status: data.status }),
      },
    });
  }

  // ==================== COLABORADORES DA OBRA (EFETIVO) ====================
  async listarColaboradores(obraId: string, empresaId: string) {
    const obra = await this.prisma.obra.findFirst({
      where: { id: obraId, empresaId },
    });
    if (!obra) throw new Error('Obra não encontrada'); // or NotFoundException

    const roles = await this.prisma.userObraRole.findMany({
      where: { obraId },
      include: {
        usuario: {
          select: {
            id: true,
            nome: true,
            email: true,
            perfilGlobal: true,
            capabilities: true,
          },
        },
        perfil: true,
      },
    });

    // Alinha o perfil da obra com o tipo do cadastro (UI nunca permite escolher outro).
    for (const role of roles) {
      const expected = perfilGlobalToObraNomeInterno(role.usuario.perfilGlobal);
      if (role.perfil.nomeInterno === expected) continue;
      const perfil = await this.ensurePerfil(expected);
      if (perfil.id === role.perfilId) continue;
      await this.prisma.userObraRole.update({
        where: { id: role.id },
        data: { perfilId: perfil.id },
      });
      role.perfilId = perfil.id;
      role.perfil = perfil;
    }

    const result: any[] = [];
    for (const role of roles) {
      const caps = await this.capabilities.resolveForUser({
        empresaId,
        perfilGlobal: role.usuario.perfilGlobal,
        capabilitiesOverride: role.usuario.capabilities,
      });
      const { capabilities: _capsJson, ...usuario } = role.usuario as any;
      result.push({
        ...role,
        usuario,
        permissoes: mergePermissoesObra(
          (role.permissoes || {}) as Record<string, string>,
          caps,
        ),
      });
    }
    return result;
  }

  /** Pessoas que podem receber o diário para aprovação nesta obra. */
  async listarAprovadores(obraId: string, empresaId: string) {
    const obra = await this.prisma.obra.findFirst({
      where: { id: obraId, empresaId },
      select: { id: true },
    });
    if (!obra) throw new Error('Obra não encontrada');

    const [usuarios, vinculos] = await Promise.all([
      this.prisma.usuario.findMany({
        where: { empresaId, deletedAt: null },
        select: {
          id: true,
          nome: true,
          email: true,
          perfilGlobal: true,
          capabilities: true,
        },
        orderBy: { nome: 'asc' },
      }),
      this.prisma.userObraRole.findMany({
        where: { obraId },
        select: { usuarioId: true },
      }),
    ]);
    const naObra = new Set(vinculos.map((v) => v.usuarioId));

    const aprovadores: {
      id: string;
      nome: string;
      email: string;
      perfilGlobal: string;
    }[] = [];
    for (const usuario of usuarios) {
      const caps = await this.capabilities.resolveForUser({
        empresaId,
        perfilGlobal: usuario.perfilGlobal,
        capabilitiesOverride: usuario.capabilities,
      });
      if (
        !podeReceberAprovacao({
          perfilGlobal: usuario.perfilGlobal,
          aprovarRdo: caps.aprovarRdo,
          acessoTodasObras: caps.acessoTodasObras,
          vinculadoAObra: naObra.has(usuario.id),
        })
      ) {
        continue;
      }
      aprovadores.push({
        id: usuario.id,
        nome: usuario.nome,
        email: usuario.email,
        perfilGlobal: usuario.perfilGlobal,
      });
    }
    return aprovadores;
  }

  async adicionarColaborador(
    obraId: string,
    empresaId: string,
    data: { usuarioId: string; perfilId?: number; permissoes?: any },
  ) {
    const obra = await this.prisma.obra.findFirst({
      where: { id: obraId, empresaId },
      include: {
        empresa: {
          select: { razaoSocial: true, nomeFantasia: true, nomeCompleto: true },
        },
      },
    });
    if (!obra) throw new Error('Obra não encontrada');

    const usuario = await this.prisma.usuario.findFirst({
      where: { id: data.usuarioId, empresaId, deletedAt: null },
      select: {
        nome: true,
        email: true,
        perfilGlobal: true,
        capabilities: true,
      },
    });
    if (!usuario) {
      throw new BadRequestException(
        'Usuário não encontrado nesta empresa.',
      );
    }

    const caps = await this.capabilities.resolveForUser({
      empresaId,
      perfilGlobal: usuario.perfilGlobal,
      capabilitiesOverride: usuario.capabilities,
    });
    const permissoes = mergePermissoesObra(
      (data.permissoes || {}) as Record<string, string>,
      caps,
    );

    let finalPerfilId = data.perfilId;
    if (!finalPerfilId) {
      const nomeInterno = perfilGlobalToObraNomeInterno(usuario.perfilGlobal);
      const perfilPadrao = await this.ensurePerfil(nomeInterno);
      finalPerfilId = perfilPadrao.id;
    }

    const role = await this.prisma.userObraRole.upsert({
      where: { usuarioId_obraId: { usuarioId: data.usuarioId, obraId } },
      update: { perfilId: finalPerfilId, permissoes },
      create: {
        obraId,
        usuarioId: data.usuarioId,
        perfilId: finalPerfilId,
        permissoes,
      },
    });

    try {
      if (usuario.email) {
        const nomeEmpresa =
          obra.empresa.nomeFantasia ||
          obra.empresa.razaoSocial ||
          obra.empresa.nomeCompleto ||
          'sua empresa';
        await this.emailService.enviarVinculoObra({
          email: usuario.email,
          nomeUsuario: usuario.nome,
          nomeEmpresa,
          nomeObra: obra.nome,
        });
      }
    } catch {
      // não bloqueia o vínculo se o e-mail falhar
    }

    return role;
  }

  async editarColaborador(
    obraId: string,
    empresaId: string,
    usuarioId: string,
    data: { perfilId?: number; permissoes?: any },
  ) {
    const role = await this.prisma.userObraRole.findFirst({
      where: { obraId, usuarioId, obra: { empresaId } },
      include: {
        usuario: {
          select: { perfilGlobal: true, capabilities: true },
        },
      },
    });
    if (!role) throw new Error('Vínculo não encontrado');

    let permissoes = data.permissoes;
    if (permissoes !== undefined) {
      const caps = await this.capabilities.resolveForUser({
        empresaId,
        perfilGlobal: role.usuario.perfilGlobal,
        capabilitiesOverride: role.usuario.capabilities,
      });
      permissoes = mergePermissoesObra(
        permissoes as Record<string, string>,
        caps,
      );
    }

    return this.prisma.userObraRole.update({
      where: { id: role.id },
      data: {
        ...(data.perfilId && { perfilId: data.perfilId }),
        ...(permissoes !== undefined && { permissoes }),
      },
    });
  }

  async removerColaborador(
    obraId: string,
    empresaId: string,
    usuarioId: string,
  ) {
    const role = await this.prisma.userObraRole.findFirst({
      where: { obraId, usuarioId, obra: { empresaId } },
    });
    if (!role) throw new Error('Vínculo não encontrado');

    return this.prisma.userObraRole.delete({ where: { id: role.id } });
  }

  async getDashboardPainel(obraId: string, empresaId: string) {
    const obra = await this.prisma.obra.findFirst({
      where: { id: obraId, empresaId, deletedAt: null },
    });
    if (!obra) {
      throw new Error('Obra não encontrada ou sem acesso.');
    }

    const tenantRdo = { obraId, deletedAt: null, obra: { empresaId } };

    const [rdosPendentes, latestRdos, diariosRecentes] = await Promise.all([
      this.prisma.rdo.count({
        where: { ...tenantRdo, status: 'SUBMETIDO' },
      }),
      this.prisma.rdo.findMany({
        where: tenantRdo,
        orderBy: { dataReferencia: 'desc' },
        take: 5,
        include: {
          efetivos: { where: { deletedAt: null } },
          atividades: { where: { deletedAt: null } },
        },
      }),
      this.prisma.rdo.findMany({
        where: tenantRdo,
        orderBy: [{ dataReferencia: 'desc' }, { updatedAt: 'desc' }],
        take: 30,
        select: { id: true, dataReferencia: true, dadosExtras: true },
      }),
    ]);

    let efetivoHoje = 0;
    if (latestRdos.length > 0) {
      const latestRdo = latestRdos[0];
      const d = (latestRdo.dadosExtras as any) || {};
      const profissionais = d.profissionais || [];
      if (Array.isArray(profissionais) && profissionais.length > 0) {
        efetivoHoje = profissionais.reduce(
          (sum: number, p: any) => sum + Number(p.quantidade || 0),
          0,
        );
      } else {
        efetivoHoje = latestRdo.efetivos.reduce(
          (sum, item) => sum + (item.quantidade || 0),
          0,
        );
      }
    }

    const atividadesRecentes = latestRdos.map((rdo) => {
      const d = (rdo.dadosExtras as any) || {};
      const atividades = d.atividadesExecutadas || [];
      let desc = 'Nenhuma atividade registrada.';
      if (Array.isArray(atividades) && atividades.length > 0) {
        desc = atividades.map((a: any) => a.descricao).join(', ');
      } else if (rdo.atividades.length > 0) {
        desc = rdo.atividades.map((a) => a.descricao).join(', ');
      }
      return {
        id: rdo.id,
        dataReferencia: rdo.dataReferencia,
        status: rdo.status,
        descricao: desc,
      };
    });

    let origemPendencias: { id: string; dataReferencia: Date } | null = null;
    let pendencias: AtividadePendentePainel[] = [];
    for (const diario of diariosRecentes) {
      const lista = pendenciasDoDiario(diario.dadosExtras);
      if (lista === null) continue;
      origemPendencias = {
        id: diario.id,
        dataReferencia: diario.dataReferencia,
      };
      pendencias = lista;
      break;
    }

    return {
      rdosPendentes,
      efetivoHoje,
      status: obra.status,
      atividadesRecentes,
      atividadesPendentes: {
        rdoId: origemPendencias?.id || null,
        dataReferencia: origemPendencias?.dataReferencia || null,
        grupos: agruparPorResponsavel(pendencias),
      },
    };
  }
}
