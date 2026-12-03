import { Action2, registerAction2 } from '../../upstream/src/vs/platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../upstream/src/vs/platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../upstream/src/vs/platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../upstream/src/vs/workbench/services/editor/common/editorService.js';
import { t } from '../../../shared/core/i18n/index.js';
import { Registry } from '../../upstream/src/vs/platform/registry/common/platform.js';
import { SyncDescriptor } from '../../upstream/src/vs/platform/instantiation/common/descriptors.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../upstream/src/vs/workbench/browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../upstream/src/vs/workbench/common/editor.js';
import { ThreadInput, ThreadSerializer, UnavailableThreadInput } from './threadInput.js';
import { ThreadPane } from './threadPane.js';
import { Disposable } from '../../upstream/src/vs/base/common/lifecycle.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../upstream/src/vs/workbench/common/contributions.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../upstream/src/vs/workbench/services/editor/common/editorResolverService.js';
import { ThreadOutlineCreator } from '../search/threadOutline.js';
import './threadCacheActions.js';

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
  EditorPaneDescriptor.create(ThreadPane, ThreadPane.ID, 'Thread'), [new SyncDescriptor(ThreadInput), new SyncDescriptor(UnavailableThreadInput)],
);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ThreadInput.ID, ThreadSerializer);

/** 通过原版解析器恢复关闭、历史导航及拖拽产生的资源输入。 */
class ThreadEditorContribution extends Disposable {
  constructor(@IEditorResolverService resolver: IEditorResolverService) {
    super();
    this._register(resolver.registerEditor('*', {
      id: ThreadInput.ID, label: 'Thread', priority: RegisteredEditorPriority.exclusive,
    }, {
      canSupportResource: resource => resource.scheme === 'boxteam-thread',
    }, {
      createEditorInput: input => {
        const editor = ThreadInput.fromResource(input.resource, input.label, input.options?.viewState);
        return { editor, options: input.options };
      },
    }));
  }
}
registerWorkbenchContribution2('boxteam.threadEditor', ThreadEditorContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2('boxteam.threadOutline', ThreadOutlineCreator, WorkbenchPhase.BlockRestore);

registerAction2(class extends Action2 {
  constructor() {
    super({ id: 'boxteam.thread.switch', f1: true,
      title: { value: t('thread.host.selectThread'), original: 'Switch thread in this session' },
      precondition: ContextKeyExpr.equals('activeEditor', ThreadInput.ID),
    });
  }
  run(accessor: ServicesAccessor): void {
    const pane = accessor.get(IEditorService).activeEditorPane;
    if (pane instanceof ThreadPane) pane.openThreadQuickPick();
  }
});
