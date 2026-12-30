import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  authGetToken,
  authVerifyToken,
  getReviewApiErrorMessage,
  getReviewEvidenceSaveErrorMessage,
  getReviewUserWebSocketUrl,
  getReviewWebSocketUrl,
  reviewAnnotationCheck,
  reviewAttachmentUpload,
  reviewCommentDelete,
  reviewCommentGetByAnnotation,
  reviewCommentUpdate,
  reviewGetEmbedUrl,
  reviewRecordCreate,
  reviewRecordGetByTaskId,
  reviewTaskGetHistory,
  reviewTaskGetList,
  reviewTaskGetWorkflow,
  reviewTaskSubmitToNext,
  reviewVerifyWorkflow,
  reviewAttachmentDelete,
  reviewWorkflowSyncMutation,
  reviewWorkflowSyncQuery,
  shouldRetryAttachmentUploadAsJson,
  normalizeReviewTask,
  normalizeReviewAttachment,
  normalizeAnnotationComment,
  normalizeAnnotationReviewStateView,
  ReviewApiHttpError,
  unwrapRecordIdDebugShape,
} from './reviewApi';

import { present } from '@/testing/present';

describe('reviewApi base url defaults', () => {
  const modelContext = { schemaVersion: 1 as const, project: 'P', dbnum: 7997, taskId: 'T', formId: 'F', node: 'jd',
    comparison: { dbnum: 7997, refno: '24381_145018', a: 626, b: 630, units: [], viewMode: 'split' as const, activeSide: 'after' as const, diffOnly: false } };
  function expectBackendFetch(fetchMock: ReturnType<typeof vi.fn>, path: string, body?: string) {
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`(?:http://localhost:3100)?${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)),
      expect.objectContaining({
        method: 'POST',
        ...(body ? { body } : {}),
      })
    );
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv('MODE', 'test');
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });
  });

  it('round-trips model context in confirmation and workflow records without silently dropping invalid context', async () => {
    const clearanceSnapshot = { schemaVersion: 1, modelContext, coordinateSpaces: { component: 'design-world-m', pipe: 'e3d-world-mm', bran: 'e3d-world-mm' },
      component: { records: [], activeId: null }, pipe: { results: [], minDistance: null }, bran: { branGroups: [] } };
    const record = { id: 'R', task_id: 'T', form_id: 'F', model_context: modelContext, clearance_snapshot: clearanceSnapshot, record_revision: 'revision-loaded', current_node: 'jd', operator_id: 'JH', dimension_document_version: 0 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, records: [record] }), { status: 200 })));
    expect((await reviewRecordGetByTaskId('T')).records?.[0]).toEqual(expect.objectContaining({ modelContext, clearanceSnapshot, recordRevision: 'revision-loaded', currentNode: 'jd', operatorId: 'JH', formId: 'F', dimensionDocumentVersion: 0 }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 200, data: { records: [record] } }), { status: 200 })));
    expect((await reviewWorkflowSyncQuery({ formId: 'F', token: 'test-token', actor: { id: 'JH', name: 'JH', roles: 'jd' } })).data?.records[0]).toEqual(expect.objectContaining({ modelContext, clearanceSnapshot, recordRevision: 'revision-loaded', currentNode: 'jd', operatorId: 'JH', formId: 'F', dimensionDocumentVersion: 0 }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, records: [{ ...record, clearance_snapshot: { ...clearanceSnapshot, coordinateSpaces: { component: 'scene' } } }] }), { status: 200 })));
    await expect(reviewRecordGetByTaskId('T')).rejects.toThrow('净距快照');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, records: [{ id: 'R', modelContext: { ...modelContext, comparison: { ...modelContext.comparison, a: 630 } } }] }), { status: 200 })));
    await expect(reviewRecordGetByTaskId('T')).rejects.toThrow('上下文无效');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, records: [{ ...record, record_revision: 12 }] }), { status: 200 })));
    await expect(reviewRecordGetByTaskId('T')).rejects.toThrow('修订标识无效');
  });

  it('normalizes and stores standalone auth token responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        token: 'standalone-token',
        expires_in: 3600,
      }), { status: 200 })
    ));

    const response = await authGetToken({
      projectId: 'AvevaMarineSample',
      userId: 'SJ',
      role: 'sj',
    });

    expect(response.code).toBe(0);
    expect(response.data?.token).toBe('standalone-token');
    expect(localStorage.setItem).toHaveBeenCalledWith('review_auth_token', 'standalone-token');
  });

  it('disables review websocket urls when no explicit websocket base is configured', () => {
    expect(getReviewWebSocketUrl()).toBeNull();
    expect(getReviewUserWebSocketUrl('reviewer_001')).toBeNull();
  });

  it('builds review websocket urls from an explicit websocket base', () => {
    vi.stubEnv('VITE_REVIEW_WS_BASE_URL', 'http://review-web.local');

    expect(getReviewWebSocketUrl()).toBe('ws://review-web.local/ws/review');
    expect(getReviewUserWebSocketUrl('reviewer_001')).toBe(
      'ws://review-web.local/ws/review/user/reviewer_001'
    );
  });

  it('uses 3100 default backend when building embed url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'ok',
        data: {
          token: 'token-1',
          relative_path: '/review/embed',
          query: { form_id: 'FORM-1' },
          lineage: { form_id: 'FORM-1', task_id: null, current_node: null, status: null },
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewGetEmbedUrl('project-1', 'user-1');
    const url = new URL(result.url);

    expectBackendFetch(fetchMock, '/api/review/embed-url');
    expect(url.searchParams.get('user_token')).toBe('token-1');
    expect(url.searchParams.get('form_id')).toBe('FORM-1');
    expect(url.searchParams.get('output_project')).toBeNull();
    expect(url.searchParams.get('workflow_mode')).toBeNull();
    expect(url.searchParams.get('project_id')).toBeNull();
    expect(url.searchParams.get('user_id')).toBeNull();
  });

  it('passes workflow_role as the primary field and role as a compatibility field when requesting embed url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'ok',
        data: {
          token: 'token-role',
          relative_path: '/review/embed',
          query: { form_id: 'FORM-ROLE' },
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await reviewGetEmbedUrl('project-1', 'user-1', 'jd');

    expectBackendFetch(
      fetchMock,
      '/api/review/embed-url',
      JSON.stringify({ project_id: 'project-1', user_id: 'user-1', workflow_role: 'jd', role: 'jd' })
    );
  });

  it('adds form_id when loading review tasks by form id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        tasks: [],
        total: 0,
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await reviewTaskGetList({ formId: 'FORM-FB4EF9F13DF1' });

    expect(present(fetchMock.mock.calls[0], 'fetch call #1')[0]).toEqual(
      expect.stringMatching(/\/api\/review\/tasks\?form_id=FORM-FB4EF9F13DF1$/),
    );
  });

  it('normalizes /workflow history steps with the same rule as task workflowHistory', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        currentNode: 'sj',
        currentNodeName: '编制',
        history: [
          { node: 'sj', action: 'submit', operatorId: 'SJ', operatorName: '王设计', comment: null, timestamp: '2026-10-10 06:52:00' },
          { node: 'jd', action: 'return', operatorId: 'JH', operatorName: '张校对员', comment: '退回', timestamp: '2026-10-10 06:55:00' },
        ],
      }), { status: 200 })
    ));

    const response = await reviewTaskGetWorkflow('task-1');

    expect(response.currentNode).toBe('sj');
    expect(response.history.map((step) => step.timestamp)).toEqual([
      new Date('2026-10-10 06:52:00').getTime(),
      new Date('2026-10-10 06:55:00').getTime(),
    ]);
    expect(response.history[1]).toMatchObject({ node: 'jd', action: 'return', operatorName: '张校对员', comment: '退回' });
  });

  it('normalizes standalone review task lists returned in data', async () => {
    const task = {
      id: 'review_tasks:`task-standalone`',
      logical_id: 'task-standalone',
      form_id: 'FORM-STANDALONE',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        data: [task],
        total: 1,
      }), { status: 200 })
    ));

    const response = await reviewTaskGetList({ formId: 'FORM-STANDALONE' });

    expect(response.tasks).toEqual([
      expect.objectContaining({
        id: 'task-standalone',
        formId: 'FORM-STANDALONE',
      }),
    ]);
  });

  it('normalizes standalone confirmed-record create responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        data: {
          id: 'review_records:`record-standalone`',
          logical_id: 'record-standalone',
          taskId: 'task-standalone',
          formId: 'FORM-STANDALONE',
          type: 'batch',
          annotations: [],
          cloudAnnotations: [{
            id: 'cloud-1',
            screenshot: {
              attachmentId: 'attachment-1',
              url: 'data:image/png;base64,iVBORw0KGgo=',
              mimeType: 'image/png',
            },
          }],
          rectAnnotations: [],
          obbAnnotations: [],
          measurements: [],
          created_at: '2026-07-28T20:23:43.956Z',
        },
      }), { status: 200 })
    ));

    const response = await reviewRecordCreate({
      taskId: 'task-standalone',
      formId: 'FORM-STANDALONE',
      type: 'batch',
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      note: '',
    });

    expect(response.record).toEqual(expect.objectContaining({
      id: 'record-standalone',
      taskId: 'task-standalone',
      confirmedAt: Date.parse('2026-07-28T20:23:43.956Z'),
      cloudAnnotations: [expect.objectContaining({ id: 'cloud-1' })],
    }));
  });

  it('decides the JSON upload fallback by semantics, not by one framework wording', () => {
    // axum 现行文案：即便状态码与预期不符也必须继续兜底，否则 standalone 上传直接断掉
    expect(shouldRetryAttachmentUploadAsJson(
      400,
      'Expected request with `Content-Type: application/json`',
    )).toBe(true);
    expect(shouldRetryAttachmentUploadAsJson(
      500,
      'Expected request with `Content-Type: application/json`',
    )).toBe(true);

    // 换过措辞（框架升级/换实现）仍能识别：只要说明「Content-Type 要 application/json」
    expect(shouldRetryAttachmentUploadAsJson(
      415,
      '{"error":"expected content-type application/json, got multipart/form-data"}',
    )).toBe(true);
    expect(shouldRetryAttachmentUploadAsJson(
      400,
      'Unsupported Content_Type; this endpoint only accepts APPLICATION/JSON',
    )).toBe(true);

    // plant-model-gen 的真实校验失败不能被误判成需要兜底，否则会把 50MB 文件再用 base64 打一遍
    expect(shouldRetryAttachmentUploadAsJson(
      413,
      '{"success":false,"error_message":"文件超过 50MB 上限（当前 62.0MB）"}',
    )).toBe(false);
    expect(shouldRetryAttachmentUploadAsJson(
      415,
      '{"success":false,"error_message":"不支持的文件类型「.exe」","operation":"review.attachments.validate_ext"}',
    )).toBe(false);
    expect(shouldRetryAttachmentUploadAsJson(
      403,
      '{"success":false,"error_message":"仅任务发起人可编辑附件"}',
    )).toBe(false);
    expect(shouldRetryAttachmentUploadAsJson(504, '')).toBe(false);
  });

  it('retries standalone attachment uploads as JSON with PNG content', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(
        'Expected request with `Content-Type: application/json`',
        { status: 400 },
      ))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        data: {
          logical_id: 'attachment-1',
          name: 'cloud.png',
          mimeType: 'image/png',
          url: 'data:image/png;base64,iVBORw0KGgo=',
          uploadedAt: 123,
        },
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await reviewAttachmentUpload(
      'task-1',
      new File([new Uint8Array([137, 80, 78, 71])], 'cloud.png', { type: 'image/png' }),
      { fileType: 'annotation_screenshot', sourceAnnotationId: 'cloud-1' },
    );

    expect(response.attachment).toEqual(expect.objectContaining({
      id: 'attachment-1',
      mimeType: 'image/png',
    }));
    expect(present(fetchMock.mock.calls[1], 'fetch call #2')[1]).toEqual(expect.objectContaining({
      headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      body: expect.stringContaining('"contentBase64"'),
    }));
  });

  it('does not re-send the file as base64 when the server rejected the file itself', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      '{"success":false,"error_message":"文件超过 50MB 上限（当前 62.0MB）"}',
      { status: 413 },
    ));
    vi.stubGlobal('fetch', fetchMock);

    await expect(reviewAttachmentUpload(
      'task-1',
      new File([new Uint8Array([37, 80, 68, 70])], 'big.pdf', { type: 'application/pdf' }),
    )).rejects.toThrow(/413/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('adds form_id when loading task confirmed records with form scope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        records: [],
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await reviewRecordGetByTaskId('task-form-scope', { formId: 'FORM-SCOPE' });

    expect(present(fetchMock.mock.calls[0], 'fetch call #1')[0]).toEqual(
      expect.stringMatching(/\/api\/review\/records\/by-task\/task-form-scope\?form_id=FORM-SCOPE$/),
    );
  });

  it('tolerates lineage metadata in embed-url payloads for existing tasks', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'ok',
        data: {
          token: 'token-2',
          relative_path: '/review/embed',
          query: { form_id: 'FORM-LINEAGE' },
          lineage: {
            form_id: 'FORM-LINEAGE',
            task_id: 'task-form-lineage',
            current_node: 'jd',
            status: 'in_review',
          },
          task: {
            id: 'task-form-lineage',
            form_id: 'FORM-LINEAGE',
            current_node: 'jd',
            status: 'in_review',
          },
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewGetEmbedUrl('project-2', 'user-2');

    const url = new URL(result.url);
    expect(url.searchParams.get('user_token')).toBe('token-2');
    expect(url.searchParams.get('form_id')).toBe('FORM-LINEAGE');
    expect(url.searchParams.get('output_project')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not leak project identity into embed URL query', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'ok',
        data: {
          token: 'token-ams',
          relative_path: '/review/embed',
          query: { form_id: 'FORM-AMS' },
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewGetEmbedUrl('AvevaMarineSample', 'user-ams');

    const url = new URL(result.url);
    expect(url.searchParams.get('project_id')).toBeNull();
    expect(url.searchParams.get('output_project')).toBeNull();
    expect(url.searchParams.get('user_id')).toBeNull();
    expect(url.searchParams.get('user_role')).toBeNull();
    expect(url.searchParams.get('form_id')).toBe('FORM-AMS');
    expect(url.searchParams.get('user_token')).toBe('token-ams');
  });

  it('sanitizes direct backend embed url to token-primary query params', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'ok',
        url: 'http://review-web.local/review/3d-view?form_id=FORM-DIRECT&user_token=token-direct&user_id=SJ&user_role=sj&workflow_role=jd&role=sh&project_id=legacy-project&workflow_mode=external',
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewGetEmbedUrl('AvevaMarineSample', 'SJ', 'sj');

    const url = new URL(result.url);
    expect(url.origin).toBe('http://review-web.local');
    expect(url.pathname).toBe('/review/3d-view');
    expect(url.searchParams.get('form_id')).toBe('FORM-DIRECT');
    expect(url.searchParams.get('user_token')).toBe('token-direct');
    expect(url.searchParams.get('workflow_mode')).toBeNull();
    expect(url.searchParams.get('output_project')).toBeNull();
    expect(url.searchParams.get('user_id')).toBeNull();
    expect(url.searchParams.get('user_role')).toBeNull();
    expect(url.searchParams.get('workflow_role')).toBeNull();
    expect(url.searchParams.get('role')).toBeNull();
    expect(url.searchParams.get('project_id')).toBeNull();
  });

  it('uses 3100 default backend when verifying token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 0,
        message: 'ok',
        data: { valid: true },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await authVerifyToken('token-verify');

    expectBackendFetch(fetchMock, '/api/auth/verify');
  });

  it('verifies embed token without sending form_id lineage hints', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 0,
        message: 'ok',
        data: { valid: true },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await authVerifyToken('token-verify');

    expectBackendFetch(
      fetchMock,
      '/api/auth/verify',
      JSON.stringify({ token: 'token-verify' })
    );
  });

  it('normalizes snake_case verify claims for embed trusted identity', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 0,
        message: 'ok',
        data: {
          valid: true,
          claims: {
            project_id: 'AvevaMarineSample',
            user_id: 'JH',
            form_id: 'FORM-VERIFY-1',
            role: 'sj',
            workflow_mode: 'external',
            exp: 1774949170,
            iat: 1774862770,
          },
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await authVerifyToken('token-verify');

    expect(result.data?.claims).toEqual({
      projectId: 'AvevaMarineSample',
      userId: 'JH',
      formId: 'FORM-VERIFY-1',
      role: 'sj',
      workflowMode: 'external',
      exp: 1774949170,
      iat: 1774862770,
    });
  });

  it('includes stable form lineage when creating confirmed records', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        record: {
          id: 'record-1',
          taskId: 'task-1',
          formId: 'FORM-LINEAGE-1',
          recordRevision: 'revision-saved',
          currentNode: 'jd',
          operatorId: 'JH',
          type: 'batch',
          annotations: [],
          cloudAnnotations: [],
          rectAnnotations: [],
          measurements: [],
          note: 'ok',
          confirmedAt: 1700000000000,
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const legacyResponse = await reviewRecordCreate({
      taskId: 'task-1',
      formId: 'FORM-LINEAGE-1',
      recordBaseRevision: 'revision-loaded',
      type: 'batch',
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      note: 'ok',
    });

    expect(legacyResponse.record?.dimensionDocument).toBeUndefined();
    expect(legacyResponse.record?.dimensionDocumentVersion).toBeUndefined();
    expect(legacyResponse.record?.recordRevision).toBe('revision-saved');
    expect(legacyResponse.record?.currentNode).toBe('jd');
    expect(legacyResponse.record?.operatorId).toBe('JH');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/review\/records$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          taskId: 'task-1',
          formId: 'FORM-LINEAGE-1',
          recordBaseRevision: 'revision-loaded',
          type: 'batch',
          annotations: [],
          cloudAnnotations: [],
          rectAnnotations: [],
          measurements: [],
          note: 'ok',
        }),
      })
    );
  });

  it('serializes optional dimension document fields on confirmed record requests', async () => {
    const dimensionDocument = {
      schemaVersion: 2 as const,
      documentId: 'dimension-document-api',
      records: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        record: {
          id: 'record-dimension',
          taskId: 'task-dimension',
          type: 'batch',
          annotations: [],
          cloudAnnotations: [],
          rectAnnotations: [],
          measurements: [],
          note: '',
          dimensionDocument,
          dimensionDocumentVersion: 5,
          confirmedAt: 1700000000000,
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await reviewRecordCreate({
      taskId: 'task-dimension',
      type: 'batch',
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      note: '',
      dimensionDocument,
      dimensionDocumentBaseVersion: 4,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/review\/records$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          taskId: 'task-dimension',
          type: 'batch',
          annotations: [],
          cloudAnnotations: [],
          rectAnnotations: [],
          measurements: [],
          note: '',
          dimensionDocument,
          dimensionDocumentBaseVersion: 4,
        }),
      }),
    );
    expect(response.record?.dimensionDocument).toEqual(dimensionDocument);
    expect(response.record?.dimensionDocumentVersion).toBe(5);
  });

  it('仅草稿截图清理附带来源和单号，普通附件删除地址不变', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{"success":true}'));
    vi.stubGlobal('fetch', fetchMock);
    await reviewAttachmentDelete('img', { formId: 'A/B', annotationId: 'a+b' });
    await reviewAttachmentDelete('plain');
    expect(fetchMock.mock.calls[0]![0]).toContain('/attachments/img?form_id=A%2FB&source_annotation_id=a%2Bb');
    expect(fetchMock.mock.calls[1]![0]).toMatch(/\/attachments\/plain$/);
  });

  it('保留已提交但详情待刷新的回执标记', async () => {
    const stub = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      code: 200, message: '已提交', data: {
        task_id: 't', current_node: 'sj', task_status: 'draft', details_unavailable: true,
      },
    }), { status: 200 }));
    try {
      const res = await reviewWorkflowSyncMutation({
        formId: 'F', token: 'test-token', action: 'return',
        actor: { id: 'JH', name: '校核', roles: 'jd' },
        nextStep: { assigneeId: 'SJ', name: '设计', roles: 'sj' },
      });
      expect(res.data).toMatchObject({ taskId: 't', currentNode: 'sj', taskStatus: 'draft', detailsUnavailable: true });
    } finally {
      stub.mockRestore();
    }
  });

  it('uses attachment description as visible name when workflow/sync only returns description fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'success',
        data: {
          records: [],
          annotation_comments: [],
          attachments: [
            {
              id: 'att-desc-1',
              description: 'AUTO-ATTACHMENT-LABEL',
              route_url: '/files/review_attachments/att-desc-1.png',
              public_url: 'http://127.0.0.1:3100/files/review_attachments/att-desc-1.png',
              file_ext: '.png',
            },
          ],
          current_node: 'pz',
          task_status: 'approved',
          form_status: 'approved',
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewWorkflowSyncQuery({
      formId: 'FORM-ATTACH-1',
      token: 'token-attachment',
      actor: {
        id: 'PZ',
        name: 'PZ',
        roles: 'pz',
      },
    });

    expect(result.data?.attachments).toEqual([
      expect.objectContaining({
        id: 'att-desc-1',
        name: 'AUTO-ATTACHMENT-LABEL',
        url: expect.stringContaining('/files/review_attachments/att-desc-1.png'),
      }),
    ]);
  });

  it('normalizes optional workflow dimension fields from snake_case', async () => {
    const dimensionDocument = {
      schemaVersion: 1 as const,
      documentId: 'workflow-dimension-api',
      records: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'success',
        data: {
          records: [{
            id: 'workflow-record-dimension',
            task_id: 'task-dimension',
            type: 'batch',
            annotations: [],
            cloud_annotations: [],
            rect_annotations: [],
            obb_annotations: [],
            measurements: [],
            note: '',
            confirmed_at: '2026-07-19T12:00:00Z',
            dimension_document: dimensionDocument,
            dimension_document_version: 7,
          }],
          annotation_comments: [],
          attachments: [],
        },
      }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewWorkflowSyncQuery({
      formId: 'FORM-DIMENSION',
      token: 'token-dimension',
      actor: {
        id: 'SJ',
        name: 'SJ',
        roles: 'sj',
      },
    });

    expect(result.data?.records[0]?.dimensionDocument).toEqual(dimensionDocument);
    expect(result.data?.records[0]?.dimensionDocumentVersion).toBe(7);
  });

  it('normalizes annotation check payloads from snake_case to camelCase', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        data: {
          passed: false,
          recommended_action: 'return',
          current_node: 'jd',
          summary: {
            total: 3,
            open: 1,
            pending_review: 1,
            approved: 0,
            rejected: 1,
          },
          blockers: [
            {
              annotation_id: 'ann-1',
              annotation_type: 'text',
              title: '泵基础位置冲突',
              description: '与支架干涉',
              state_code: 'rejected',
              state_label: '已驳回',
              refnos: ['24381/145018'],
              updated_at: 1710000000000,
              updated_by_name: '张三',
              updated_by_role: 'reviewer',
              note: '修改不完整',
            },
          ],
          message: '存在未通过批注，应先驳回或重新处理',
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await reviewAnnotationCheck({
      taskId: 'task-1',
      formId: 'FORM-1',
      currentNode: 'jd',
      intent: 'submit_next',
      includedTypes: ['text', 'cloud', 'rect'],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/review\/annotations\/check$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          task_id: 'task-1',
          form_id: 'FORM-1',
          current_node: 'jd',
          intent: 'submit_next',
          included_types: ['text', 'cloud', 'rect'],
          token: undefined,
        }),
      })
    );
    expect(response).toEqual({
      success: true,
      data: {
        passed: false,
        recommendedAction: 'return',
        currentNode: 'jd',
        summary: {
          total: 3,
          open: 1,
          pendingReview: 1,
          approved: 0,
          rejected: 1,
        },
        blockers: [
          {
            annotationId: 'ann-1',
            annotationType: 'text',
            title: '泵基础位置冲突',
            description: '与支架干涉',
            stateCode: 'rejected',
            stateLabel: '已驳回',
            refnos: ['24381/145018'],
            updatedAt: 1710000000000,
            updatedByName: '张三',
            updatedByRole: 'reviewer',
            note: '修改不完整',
          },
        ],
        message: '存在未通过批注，应先驳回或重新处理',
      },
      errorCode: undefined,
      errorMessage: undefined,
    });
  });

  it('sends workflow verify payloads and normalizes pass responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'ok',
        data: {
          passed: true,
          action: 'active',
          current_node: 'sj',
          task_status: 'draft',
          next_step: 'jd',
          reason: '允许流转',
          recommended_action: 'proceed',
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await reviewVerifyWorkflow({
      formId: 'FORM-VERIFY-1',
      token: 'verify-token-1',
      action: 'active',
      actor: {
        id: 'SJ',
        name: 'SJ',
        roles: 'sj',
      },
      comments: '送审',
      nextStep: {
        assigneeId: 'JH',
        name: 'JH',
        roles: 'jd',
      },
      metadata: {
        source: 'simulator',
      },
    });

    expectBackendFetch(
      fetchMock,
      '/api/review/workflow/verify',
      JSON.stringify({
        form_id: 'FORM-VERIFY-1',
        token: 'verify-token-1',
        action: 'active',
        actor: {
          id: 'SJ',
          name: 'SJ',
          roles: 'sj',
        },
        next_step: {
          assignee_id: 'JH',
          name: 'JH',
          roles: 'jd',
        },
        comments: '送审',
        metadata: {
          source: 'simulator',
        },
      })
    );
    expect(response).toEqual({
      code: 200,
      message: 'ok',
      data: {
        passed: true,
        action: 'active',
        currentNode: 'sj',
        taskStatus: 'draft',
        nextStep: 'jd',
        reason: '允许流转',
        recommendedAction: 'proceed',
      },
      errorCode: undefined,
      annotationCheck: undefined,
    });
  });

  it('normalizes workflow verify block responses with error_code and annotation_check', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 200,
        message: 'blocked',
        error_code: 'ANNOTATION_CHECK_FAILED',
        annotation_check: {
          passed: false,
          recommended_action: 'return',
          current_node: 'jd',
          summary: {
            total: 2,
            open: 0,
            pending_review: 1,
            approved: 0,
            rejected: 1,
          },
          blockers: [
            {
              annotation_id: 'ann-verify-1',
              annotation_type: 'text',
              state_code: 'pending_review',
              state_label: '待确认',
              refnos: ['24381/145018'],
            },
          ],
          message: '存在待确认批注',
        },
        data: {
          passed: false,
          action: 'agree',
          block_code: 'ANNOTATION_CHECK_FAILED',
          current_node: 'jd',
          task_status: 'in_review',
          next_step: 'sh',
          actor_id: 'JH',
          owner_id: 'JH',
          owner_source: 'checker',
          expected_next_node: 'sh',
          requested_next_step: {
            assignee_id: 'SH',
            name: 'SH',
            roles: 'sh',
          },
          reason: '存在待确认批注',
          recommended_action: 'return',
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await reviewVerifyWorkflow({
      formId: 'FORM-VERIFY-2',
      token: 'verify-token-2',
      action: 'agree',
      actor: {
        id: 'JH',
        name: 'JH',
        roles: 'jd',
      },
      comments: '同意',
    });

    expect(response).toEqual({
      code: 200,
      message: 'blocked',
      data: {
        passed: false,
        action: 'agree',
        blockCode: 'ANNOTATION_CHECK_FAILED',
        currentNode: 'jd',
        taskStatus: 'in_review',
        nextStep: 'sh',
        actorId: 'JH',
        ownerId: 'JH',
        ownerSource: 'checker',
        expectedNextNode: 'sh',
        requestedNextStep: {
          assigneeId: 'SH',
          name: 'SH',
          roles: 'sh',
        },
        reason: '存在待确认批注',
        recommendedAction: 'return',
      },
      errorCode: 'ANNOTATION_CHECK_FAILED',
      annotationCheck: {
        passed: false,
        recommendedAction: 'return',
        currentNode: 'jd',
        summary: {
          total: 2,
          open: 0,
          pendingReview: 1,
          approved: 0,
          rejected: 1,
        },
        blockers: [
          {
            annotationId: 'ann-verify-1',
            annotationType: 'text',
            title: undefined,
            description: undefined,
            stateCode: 'pending_review',
            stateLabel: '待确认',
            refnos: ['24381/145018'],
            updatedAt: undefined,
            updatedByName: undefined,
            updatedByRole: undefined,
            note: undefined,
          },
        ],
        message: '存在待确认批注',
      },
    });
  });

  it('preserves structured annotation check failure details on non-2xx submit responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: false,
        error_code: 'ANNOTATION_CHECK_FAILED',
        error_message: '存在待确认批注，请逐条确认后再继续',
        data: {
          passed: false,
          recommended_action: 'block',
          current_node: 'jd',
          summary: {
            total: 1,
            open: 0,
            pending_review: 1,
            approved: 0,
            rejected: 0,
          },
          blockers: [],
          message: '存在待确认批注，请逐条确认后再继续',
        },
      }), { status: 409, statusText: 'Conflict' })
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(reviewTaskSubmitToNext('task-1', 'go')).rejects.toMatchObject({
      name: 'ReviewApiHttpError',
      status: 409,
      errorCode: 'ANNOTATION_CHECK_FAILED',
      errorMessage: '存在待确认批注，请逐条确认后再继续',
      annotationCheck: expect.objectContaining({
        recommendedAction: 'block',
        currentNode: 'jd',
      }),
    });
  });

  it('formats review save availability errors without hiding explicit business errors', () => {
    expect(getReviewEvidenceSaveErrorMessage(new ReviewApiHttpError({
      status: 504,
      statusText: 'Gateway Timeout',
      message: 'HTTP 504 Gateway Timeout',
    }), '保存失败')).toBe('校审服务暂时不可用，未保存证据仍已保留，请稍后重试');

    expect(getReviewEvidenceSaveErrorMessage(new ReviewApiHttpError({
      status: 503,
      statusText: 'Service Unavailable',
      message: 'HTTP 503 Service Unavailable',
    }), '保存失败')).toBe('校审服务正在恢复，请稍后重试');

    expect(getReviewEvidenceSaveErrorMessage(new ReviewApiHttpError({
      status: 409,
      statusText: 'Conflict',
      message: '业务校验失败',
      errorMessage: '业务校验失败',
      responseBody: { error_message: '业务校验失败' },
    }), '保存失败')).toBe('业务校验失败');

    expect(getReviewEvidenceSaveErrorMessage(new Error('POST /api/review/records 超时'), '保存失败'))
      .toBe('保存请求超时，当前批注未丢失');

    expect(getReviewEvidenceSaveErrorMessage(new ReviewApiHttpError({
      status: 500,
      statusText: 'Internal Server Error',
      message: 'HTTP 500',
      responseBody: { error_message: '校审数据库上下文切换失败：review.ensure_context 超时(10000ms)' },
    }), '保存失败')).toBe('保存超时，请重试；服务器繁忙或网络较慢，你的批注仍保留');

    expect(getReviewEvidenceSaveErrorMessage(new ReviewApiHttpError({
      status: 500,
      statusText: 'Internal Server Error',
      message: 'HTTP 500 Internal Server Error',
    }), '保存失败')).toBe('保存超时，请重试；服务器繁忙或网络较慢，你的批注仍保留');
  });

  it('includes formId and taskId when updating a review comment', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await reviewCommentUpdate('comment-1', 'updated', {
      formId: 'FORM-1',
      taskId: 'task-1',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/review\/comments\/item\/comment-1$/),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: 'updated',
          formId: 'FORM-1',
          taskId: 'task-1',
        }),
      }),
    );
  });

  it('includes formId and taskId when deleting a review comment', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await reviewCommentDelete('comment-1', {
      formId: 'FORM-1',
      taskId: 'task-1',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/review\/comments\/item\/comment-1\?form_id=FORM-1&task_id=task-1$/),
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});

describe('normalizeAnnotationReviewStateView', () => {
  it('normalizes backend annotation-state history entries that use timestamp', () => {
    const state = normalizeAnnotationReviewStateView({
      formId: 'FORM-1',
      taskId: 'task-1',
      annotationId: 'annot-1',
      annotationType: 'text',
      workflowNode: 'sj',
      reviewRound: 2,
      resolutionStatus: 'fixed',
      decisionStatus: 'pending',
      note: '已修改管线',
      updatedById: 'SJ',
      updatedByName: '设计甲',
      updatedByRole: 'sj',
      updatedAt: 1710000000999,
      history: [{
        action: 'fixed',
        resolutionStatus: 'fixed',
        decisionStatus: 'pending',
        note: '已修改管线',
        operatorId: 'SJ',
        operatorName: '设计甲',
        operatorRole: 'sj',
        workflowNode: 'sj',
        timestamp: 1710000000123,
      }],
    });

    expect(state.resolutionStatus).toBe('fixed');
    expect(state.decisionStatus).toBe('pending');
    expect(state.formId).toBe('FORM-1');
    expect(state.taskId).toBe('task-1');
    expect(state.workflowNode).toBe('sj');
    expect(state.reviewRound).toBe(2);
    expect(state.updatedByRole).toBe('designer');
    expect(state.updatedAt).toBe(1710000000999);
    expect(state.history).toEqual([
      expect.objectContaining({
        action: 'fixed',
        operatorName: '设计甲',
        operatorRole: 'designer',
        note: '已修改管线',
        createdAt: 1710000000123,
      }),
    ]);
  });

  it('filters invalid backend history actions without dropping the current state', () => {
    const state = normalizeAnnotationReviewStateView({
      formId: 'FORM-1',
      taskId: 'task-1',
      annotationId: 'annot-1',
      annotationType: 'text',
      workflowNode: 'jd',
      reviewRound: 2,
      resolutionStatus: 'open',
      decisionStatus: 'rejected',
      updatedById: 'JH',
      updatedByName: '校核甲',
      updatedByRole: 'jd',
      updatedAt: 1710000000456,
      history: [{ action: 'unknown', timestamp: 1710000000456 }],
    });

    expect(state.decisionStatus).toBe('rejected');
    expect(state.updatedByRole).toBe('proofreader');
    expect(state.history).toEqual([]);
  });
});

describe('normalizeReviewTask', () => {
  it('normalizes a task with camelCase fields', () => {
    const raw = {
      id: 'task-1',
      title: 'Test',
      description: 'Desc',
      modelName: 'Model A',
      status: 'draft',
      priority: 'high',
      requesterId: 'u1',
      requesterName: 'User1',
      checkerId: 'c1',
      checkerName: 'Checker1',
      approverId: 'a1',
      approverName: 'Approver1',
      components: [],
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      currentNode: 'sj',
    };

    const task = normalizeReviewTask(raw);
    expect(task.id).toBe('task-1');
    expect(task.title).toBe('Test');
    expect(task.status).toBe('draft');
    expect(task.priority).toBe('high');
    expect(task.checkerId).toBe('c1');
    expect(task.checkerName).toBe('Checker1');
    expect(task.approverId).toBe('a1');
    expect(task.approverName).toBe('Approver1');
    expect(task.currentNode).toBe('sj');
  });

  it('normalizes a task with snake_case fields (backend format)', () => {
    const raw = {
      id: 'task-2',
      title: 'Backend task',
      model_name: 'Model B',
      status: 'in_review',
      priority: 'medium',
      requester_id: 'u2',
      requester_name: 'User2',
      checker_id: 'c2',
      checker_name: 'Checker2',
      approver_id: 'a2',
      approver_name: 'Approver2',
      components: [],
      created_at: 1700000000000,
      updated_at: 1700000000000,
      current_node: 'sh',
    };

    const task = normalizeReviewTask(raw);
    expect(task.modelName).toBe('Model B');
    expect(task.status).toBe('in_review');
    expect(task.checkerId).toBe('c2');
    expect(task.approverId).toBe('a2');
    expect(task.currentNode).toBe('sh');
    // reviewer 兼容映射到 checker
    expect(task.reviewerId).toBe('c2');
  });

  it('falls back to reviewer_id when checker_id is missing', () => {
    const raw = {
      id: 'task-3',
      title: 'Legacy',
      reviewer_id: 'r1',
      reviewer_name: 'OldReviewer',
      components: [],
      created_at: 1700000000000,
      updated_at: 1700000000000,
    };

    const task = normalizeReviewTask(raw);
    expect(task.checkerId).toBe('r1');
    expect(task.checkerName).toBe('OldReviewer');
    expect(task.reviewerId).toBe('r1');
  });

  // #86 T5：后端 WorkflowStep 的 timestamp 是 "YYYY-MM-DD HH:MM:SS" 字符串，前端要的是毫秒数
  it('normalizes backend-shaped workflow_history steps into numeric timestamps and camelCase operators', () => {
    const task = normalizeReviewTask({
      id: 'task-returned',
      title: 'Returned',
      status: 'draft',
      current_node: 'sj',
      return_reason: '支架选型复核',
      components: [],
      created_at: '2026-10-10 06:50:00',
      updated_at: '2026-10-10 08:30:00',
      workflow_history: [
        { node: 'sj', action: 'submit', operator_id: 'SJ', operator_name: '王设计', comment: null, timestamp: '2026-10-10 06:52:00' },
        { node: 'jd', action: 'return', actor_id: 'JH', actor_name: '张校对员', comment: '支架选型复核', timestamp: '2026-10-10 06:55:00' },
        { node: 'jd', action: 'return', operator_id: 'JH', operator_name: '张校对员', timestamp: 'not-a-date' },
        { action: 'return', operatorId: 'JH', timestamp: '2026-10-10 06:56:00' },
        'legacy-string-payload',
      ],
    });

    expect(task.workflowHistory).toEqual([
      { node: 'sj', action: 'submit', operatorId: 'SJ', operatorName: '王设计', timestamp: new Date('2026-10-10 06:52:00').getTime() },
      { node: 'jd', action: 'return', operatorId: 'JH', operatorName: '张校对员', comment: '支架选型复核', timestamp: new Date('2026-10-10 06:55:00').getTime() },
    ]);
    expect(task.workflowHistory?.every((step) => Number.isFinite(step.timestamp))).toBe(true);
    expect(Math.max(...(task.workflowHistory ?? []).filter((step) => step.action === 'return').map((step) => step.timestamp)))
      .toBe(new Date('2026-10-10 06:55:00').getTime());
  });

  it('keeps workflowHistory undefined when the backend omits it and empty when it sends []', () => {
    expect(normalizeReviewTask({ id: 'a', components: [] }).workflowHistory).toBeUndefined();
    expect(normalizeReviewTask({ id: 'b', components: [], workflow_history: [] }).workflowHistory).toEqual([]);
  });

  it('preserves explicit checker and approver semantics with stable component payload fields', () => {
    const task = normalizeReviewTask({
      id: 'task-payload',
      form_id: 'FORM-PAYLOAD',
      checker_id: 'checker-1',
      checker_name: 'Checker One',
      approver_id: 'approver-1',
      approver_name: 'Approver One',
      reviewer_id: 'legacy-reviewer',
      components: [
        { id: 'comp-1', refNo: '100_1', name: 'Pump-01', type: 'Pump' },
        { id: 'comp-2', refNo: '100_2', name: 'Valve-01' },
      ],
    });

    expect(task.formId).toBe('FORM-PAYLOAD');
    expect(task.checkerId).toBe('checker-1');
    expect(task.checkerName).toBe('Checker One');
    expect(task.approverId).toBe('approver-1');
    expect(task.approverName).toBe('Approver One');
    expect(task.reviewerId).toBe('checker-1');
    expect(task.components).toEqual([
      { id: 'comp-1', refNo: '100_1', name: 'Pump-01', type: 'Pump' },
      { id: 'comp-2', refNo: '100_2', name: 'Valve-01' },
    ]);
  });

  it('preserves shared handoff context from backend lineage payloads', () => {
    const createdAt = '2024-06-15T12:00:00.000Z';
    const updatedAt = '2024-06-15T13:00:00.000Z';
    const task = normalizeReviewTask({
      id: 'task-handoff-1',
      form_id: 'FORM-HANDOFF-1',
      title: 'Designer to reviewer handoff',
      model_name: 'Pipe Rack',
      requester_id: 'designer-1',
      requester_name: 'Designer One',
      checker_id: 'checker-1',
      checker_name: 'Checker One',
      approver_id: 'approver-1',
      approver_name: 'Approver One',
      status: 'submitted',
      current_node: 'jd',
      components: [
        { id: 'comp-1', refNo: '100_1', name: 'Pipe-100', type: 'Pipe' },
      ],
      workflow_history: [
        {
          node: 'sj',
          action: 'submit',
          operatorId: 'designer-1',
          operatorName: 'Designer One',
          timestamp: 1718452800000,
        },
      ],
      attachments: [
        {
          file_id: 'att-1',
          file_name: 'handoff.pdf',
          download_url: '/files/review_attachments/att-1.pdf',
          file_size: 512,
        },
      ],
      created_at: createdAt,
      updated_at: updatedAt,
    });

    expect(task.id).toBe('task-handoff-1');
    expect(task.formId).toBe('FORM-HANDOFF-1');
    expect(task.requesterId).toBe('designer-1');
    expect(task.checkerId).toBe('checker-1');
    expect(task.approverId).toBe('approver-1');
    expect(task.currentNode).toBe('jd');
    expect(task.status).toBe('submitted');
    expect(task.components).toEqual([
      { id: 'comp-1', refNo: '100_1', name: 'Pipe-100', type: 'Pipe' },
    ]);
    expect(task.workflowHistory).toEqual([
      {
        node: 'sj',
        action: 'submit',
        operatorId: 'designer-1',
        operatorName: 'Designer One',
        timestamp: 1718452800000,
      },
    ]);
    expect(task.attachments).toEqual([
      {
        id: 'att-1',
        name: 'handoff.pdf',
        url: '/files/review_attachments/att-1.pdf',
        size: 512,
        type: undefined,
        mimeType: undefined,
        uploadedAt: expect.any(Number),
      },
    ]);
    expect(task.attachments?.[0]?.uploadedAt).toBeGreaterThan(0);
    expect(task.createdAt).toBe(new Date(createdAt).getTime());
    expect(task.updatedAt).toBe(new Date(updatedAt).getTime());
  });

  it('defaults to correct values for missing fields', () => {
    const task = normalizeReviewTask({});
    expect(task.id).toBe('');
    expect(task.status).toBe('draft');
    expect(task.priority).toBe('medium');
    expect(task.currentNode).toBe('sj');
    expect(task.components).toEqual([]);
    expect(task.createdAt).toBeGreaterThan(0);
  });

  it('normalizes invalid status/priority to defaults', () => {
    const task = normalizeReviewTask({
      status: 'invalid_status',
      priority: 'super_urgent',
    });
    expect(task.status).toBe('draft');
    expect(task.priority).toBe('medium');
  });

  it('normalizes valid workflow nodes', () => {
    for (const node of ['sj', 'jd', 'sh', 'pz']) {
      const task = normalizeReviewTask({ current_node: node });
      expect(task.currentNode).toBe(node);
    }
  });

  it('defaults invalid workflow node to sj', () => {
    const task = normalizeReviewTask({ current_node: 'invalid' });
    expect(task.currentNode).toBe('sj');
  });

  it('handles form_id and formId', () => {
    const t1 = normalizeReviewTask({ formId: 'f1' });
    expect(t1.formId).toBe('f1');

    const t2 = normalizeReviewTask({ form_id: 'f2' });
    expect(t2.formId).toBe('f2');
  });

  it('normalizes timestamps from string ISO dates', () => {
    const task = normalizeReviewTask({
      created_at: '2024-06-15T12:00:00.000Z',
      updated_at: '2024-06-15T13:00:00.000Z',
    });
    expect(task.createdAt).toBe(new Date('2024-06-15T12:00:00.000Z').getTime());
    expect(task.updatedAt).toBe(new Date('2024-06-15T13:00:00.000Z').getTime());
  });

  it('normalizes timestamps from seconds to milliseconds', () => {
    const task = normalizeReviewTask({
      created_at: 1700000000,
    });
    expect(task.createdAt).toBe(1700000000000);
  });
});

describe('normalizeReviewAttachment', () => {
  it('normalizes standard attachment', () => {
    const raw = {
      id: 'att-1',
      name: 'file.pdf',
      url: 'https://example.com/file.pdf',
      size: 12345,
      mimeType: 'application/pdf',
      uploaded_at: 1700000000000,
    };

    const att = normalizeReviewAttachment(raw);
    expect(att.id).toBe('att-1');
    expect(att.name).toBe('file.pdf');
    expect(att.url).toBe('https://example.com/file.pdf');
    expect(att.size).toBe(12345);
    expect(att.mimeType).toBe('application/pdf');
  });

  it('handles alternative field names', () => {
    const raw = {
      file_id: 'att-2',
      file_name: 'drawing.dwg',
      download_url: 'https://example.com/drawing.dwg',
      file_size: 54321,
    };

    const att = normalizeReviewAttachment(raw);
    expect(att.id).toBe('att-2');
    expect(att.name).toBe('drawing.dwg');
    expect(att.url).toBe('https://example.com/drawing.dwg');
    expect(att.size).toBe(54321);
  });
});

describe('normalizeAnnotationComment', () => {
  it('normalizes a comment with camelCase', () => {
    const raw = {
      id: 'c1',
      annotationId: 'a1',
      annotationType: 'text',
      authorId: 'u1',
      authorName: 'Author',
      authorRole: 'reviewer',
      content: 'Comment text',
      createdAt: 1700000000000,
    };

    const comment = normalizeAnnotationComment(raw);
    expect(comment.id).toBe('c1');
    expect(comment.annotationId).toBe('a1');
    expect(comment.annotationType).toBe('text');
    expect(comment.content).toBe('Comment text');
  });

  it('normalizes a comment with snake_case', () => {
    const raw = {
      id: 'c2',
      annotation_id: 'a2',
      annotation_type: 'cloud',
      author_id: 'u2',
      author_name: 'Author2',
      author_role: 'proofreader',
      content: 'Cloud note',
      created_at: '2024-06-15T12:00:00.000Z',
    };

    const comment = normalizeAnnotationComment(raw);
    expect(comment.annotationId).toBe('a2');
    expect(comment.annotationType).toBe('cloud');
    expect(comment.createdAt).toBe(new Date('2024-06-15T12:00:00.000Z').getTime());
  });

  it('defaults invalid annotation type to text', () => {
    const comment = normalizeAnnotationComment({
      id: 'c3',
      annotation_type: 'invalid_type',
    });
    expect(comment.annotationType).toBe('text');
  });

  it('unwraps gen-model Debug-shaped record ids (String("…")) on id and replyToId', () => {
    const comment = normalizeAnnotationComment({
      id: 'String("comment-f7c04cba-f8b2-4762-8b61-5b641cb685f9")',
      annotation_id: 'anno-1',
      annotation_type: 'text',
      reply_to_id: 'String("comment-parent")',
      content: 'x',
    });
    expect(comment.id).toBe('comment-f7c04cba-f8b2-4762-8b61-5b641cb685f9');
    expect(comment.replyToId).toBe('comment-parent');
  });
});

describe('unwrapRecordIdDebugShape', () => {
  it('returns bare ids untouched', () => {
    expect(unwrapRecordIdDebugShape('comment-1')).toBe('comment-1');
    expect(unwrapRecordIdDebugShape('')).toBe('');
    expect(unwrapRecordIdDebugShape(undefined)).toBe('');
    expect(unwrapRecordIdDebugShape(42)).toBe('42');
  });

  it('unwraps String("…") and Number(…) Debug shapes, including Rust string escapes', () => {
    expect(unwrapRecordIdDebugShape('String("comment-abc")')).toBe('comment-abc');
    expect(unwrapRecordIdDebugShape('  String("comment-abc")  ')).toBe('comment-abc');
    expect(unwrapRecordIdDebugShape('Number(7)')).toBe('7');
    expect(unwrapRecordIdDebugShape('String("a\\"b")')).toBe('a"b');
  });

  it('leaves look-alikes that are not the Debug shape alone', () => {
    expect(unwrapRecordIdDebugShape('String(comment-1')).toBe('String(comment-1');
    expect(unwrapRecordIdDebugShape('Stringy("x")')).toBe('Stringy("x")');
  });
});

describe('Debug-shaped ids coming back from the review backend', () => {
  it('reviewCommentGetByAnnotation hands back bare ids the delete/patch routes accept', async () => {
    const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(
      url.includes('/comments/by-annotation/')
        ? {
          success: true,
          comments: [{
            id: 'String("comment-98f8c735-17f3-454a-a446-adabb30a61a9")',
            annotationId: 'anno-1',
            annotationType: 'text',
            authorId: 'SJ',
            authorName: 'SJ',
            authorRole: 'sj',
            content: 'probe',
            replyToId: null,
            createdAt: '2026-09-20T12:00:00Z',
          }],
        }
        : { success: true },
    ), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await reviewCommentGetByAnnotation('anno-1', 'text', { taskId: 'task-1' });
    expect(result.success).toBe(true);
    expect(result.comments.map((comment) => comment.id)).toEqual(['comment-98f8c735-17f3-454a-a446-adabb30a61a9']);

    await reviewCommentDelete(result.comments[0]!.id);
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/api\/review\/comments\/item\/comment-98f8c735-17f3-454a-a446-adabb30a61a9$/),
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('reviewTaskGetHistory unwraps history row ids and keeps the rest of the payload', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        history: [
          { id: 'String("history-1")', taskId: 'task-1', action: 'created', userId: 'SJ', userName: 'SJ', timestamp: 1 },
          { id: 'history-2', taskId: 'task-1', action: 'submitted', userId: 'SJ', userName: 'SJ', timestamp: 2 },
        ],
      }), { status: 200 }),
    ));

    const result = await reviewTaskGetHistory('task-1');
    expect(result.success).toBe(true);
    expect(result.history.map((item) => item.id)).toEqual(['history-1', 'history-2']);
    expect(result.history[0]).toMatchObject({ action: 'created', timestamp: 1 });
  });
});

describe('getReviewApiErrorMessage', () => {
  it('节点负责人不符时，节点叫法和负责人都取自后端消息', () => {
    expect(getReviewApiErrorMessage(new Error('保存记录失败：当前用户 SH 不是 approver 节点负责人 PZ'), '保存失败'))
      .toBe('当前节点（审核·批准）负责人是 PZ');
    expect(getReviewApiErrorMessage(new Error('保存记录失败：当前用户 JH 不是 approver 节点负责人 SH'), '保存失败'))
      .toBe('当前节点（审核·批准）负责人是 SH');
    expect(getReviewApiErrorMessage(new Error('保存记录失败：当前用户 SJ 不是 checker 节点负责人 JH'), '保存失败'))
      .toBe('当前节点（校对）负责人是 JH');
    expect(getReviewApiErrorMessage(new Error('agree 权限不足：当前请求人 JH 不是 requester 节点负责人 SJ'), '保存失败'))
      .toBe('当前节点（编制）负责人是 SJ');
  });

  it('消息里没带负责人时原样返回', () => {
    expect(getReviewApiErrorMessage(new Error('SH 不是 approver 节点负责人'), '保存失败'))
      .toBe('SH 不是 approver 节点负责人');
  });

  it('保存证据被拒时同样按后端给的负责人提示', () => {
    expect(getReviewEvidenceSaveErrorMessage(new ReviewApiHttpError({
      status: 403,
      statusText: 'Forbidden',
      message: '保存记录失败：当前用户 JH 不是 approver 节点负责人 SH',
      errorMessage: '保存记录失败：当前用户 JH 不是 approver 节点负责人 SH',
      responseBody: { error_message: '保存记录失败：当前用户 JH 不是 approver 节点负责人 SH' },
    }), '保存失败')).toBe('当前节点（审核·批准）负责人是 SH');
  });
});
