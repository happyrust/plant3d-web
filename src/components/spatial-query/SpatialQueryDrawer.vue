<template>
  <div v-if="open && pickingCenter" data-testid="spatial-pick-prompt" role="status"
    class="pointer-events-auto absolute left-1/2 top-3 z-[951] flex w-max max-w-full -translate-x-1/2 items-center gap-2 rounded-sm border border-border bg-background px-3 py-1 text-xs text-foreground shadow-md"
    @pointerdown.stop @keydown.esc.stop.prevent="cancelPickCenter">
    <MousePointerClick class="h-4 w-4 text-brand" aria-hidden="true" />
    在模型表面拾取中心点
    <button type="button" class="h-7 shrink-0 px-1 font-medium text-brand hover:underline" data-testid="spatial-query-cancel-pick" @click="cancelPickCenter">取消</button>
  </div>
  <div v-if="open" v-show="!pickingCenter" ref="drawerEl"
    role="region" aria-label="空间查询" data-testid="spatial-query-drawer"
    class="spatial-drawer pointer-events-auto absolute z-[950] flex flex-col overflow-hidden bg-background text-foreground"
    :class="{ 'is-mini': isMiniMode }"
    :style="dragPos ? { left: dragPos.left + 'px', top: dragPos.top + 'px', right: 'auto' } : undefined"
    @pointerdown.stop @wheel.stop>
    <header class="flex shrink-0 cursor-move touch-none select-none items-center justify-between border-b border-border px-2 py-0.5"
      @pointerdown="onHeaderPointerDown">
      <h2 class="flex items-center gap-1.5 text-[13px] font-semibold">
        <ScanSearch class="h-4 w-4 text-brand" aria-hidden="true" />空间查询
      </h2>
      <div class="flex items-center gap-1">
        <button type="button" class="drawer-tool"
          :title="isMiniMode ? '展开面板' : '收起面板'"
          :aria-label="isMiniMode ? '展开面板' : '收起面板'"
          data-testid="spatial-query-mini-toggle" @click="toggleMiniMode">
          <Maximize2 v-if="isMiniMode" class="h-4 w-4" />
          <Minus v-else class="h-4 w-4" />
        </button>
        <button type="button" class="drawer-tool" title="关闭空间查询" aria-label="关闭空间查询" @click="closePanel">
          <X class="h-4 w-4" />
        </button>
      </div>
    </header>

    <div v-if="isMiniMode" class="overflow-y-auto px-3 py-2 text-xs">
      <div class="flex items-center justify-between gap-2">
        <span>{{ modeLabel }} · 半径 {{ radiusMetersText }} m</span>
        <button type="button" class="py-1 font-medium text-brand hover:underline"
          data-testid="spatial-query-mini-expand" @click="expandFromMiniMode">
          展开面板
        </button>
      </div>
      <div class="truncate py-1 tabular-nums text-muted-foreground" :title="summaryText" role="status">
        {{ isQueryBusy ? statusLabel : error || (resultSet ? summaryText : '尚未查询') }}
      </div>
    </div>

    <div v-else ref="scrollEl" class="query-scroll min-h-0 overflow-y-auto overscroll-contain">
      <div class="flex flex-col gap-2.5 px-3 py-2.5">
        <div class="query-options modes" role="group" aria-label="查询模式">
          <button type="button" :aria-pressed="draft.mode === 'range'"
            title="查看范围" data-testid="spatial-mode-range" :disabled="isSearching" @click="setMode('range')">
            <Scan class="h-4 w-4" aria-hidden="true" />查看范围
          </button>
          <button type="button" :aria-pressed="draft.mode === 'distance'"
            title="查看周边物项" data-testid="spatial-mode-distance" :disabled="isSearching" @click="setMode('distance')">
            <Radar class="h-4 w-4" aria-hidden="true" />查看周边物项
          </button>
        </div>

        <button v-if="originCollapsed && resultSet" type="button"
          class="flex w-full items-center gap-2 rounded-sm py-1 text-left text-xs hover:bg-muted"
          data-testid="spatial-origin-edit" @click="originCollapsed = false">
          <MapPinned class="h-4 w-4 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate tabular-nums" :title="originText">{{ originText }}</span>
          <span class="shrink-0 font-medium text-brand">更改起点</span>
        </button>
        <section v-else class="space-y-2 text-xs">
          <div v-if="draft.mode === 'range'" role="group" aria-label="中心来源" class="query-options sources">
            <button type="button" :aria-pressed="draft.rangeCenterSource === 'selected'"
              @click="draft.rangeCenterSource = 'selected'">
              当前选中
            </button>
            <button type="button" :aria-pressed="draft.rangeCenterSource === 'pick'"
              @click="startPick">
              拾取中心
            </button>
            <button type="button" :aria-pressed="draft.rangeCenterSource === 'coordinates'"
              @click="draft.rangeCenterSource = 'coordinates'">
              手输坐标
            </button>
          </div>
          <div v-else role="group" aria-label="起始位置" class="query-options sources">
            <button type="button" :aria-pressed="draft.distanceCenterSource === 'refno'"
              @click="draft.distanceCenterSource = 'refno'">
              通过编号
            </button>
            <button v-if="spatialCapabilities.branCenterline" type="button"
              :class="{ 'bg-brand-subtle': isBranCenterlineSource }"
              :aria-pressed="isBranCenterlineSource" data-testid="distance-source-bran-centerline"
              @click="draft.distanceCenterSource = 'bran_centerline'">
              沿管道中心线
            </button>
            <button type="button" :aria-pressed="draft.distanceCenterSource === 'coordinates'"
              @click="draft.distanceCenterSource = 'coordinates'">
              通过坐标
            </button>
          </div>

          <template v-if="isRefnoDistanceSource">
            <div class="flex items-center justify-between gap-2">
              <label :for="sourceId" class="font-medium">{{ isBranCenterlineSource ? '起始管道编号' : '起始构件编号' }}</label>
              <button type="button" class="inline-flex min-h-6 items-center gap-1 font-medium text-brand hover:underline"
                data-testid="pick-from-selection" title="使用模型树或视图中的所选构件" @click="pickRefnoFromSelection">
                <MousePointerClick class="h-3.5 w-3.5" />拾取构件
              </button>
            </div>
            <input :id="sourceId" v-model.trim="draft.refno" type="text" autocomplete="off"
              :placeholder="isBranCenterlineSource ? '如 24381_145018' : '如 24381_100818'"
              class="query-input font-mono" data-testid="spatial-refno-input" @keydown.enter.prevent="runQuery" />
            <p v-if="isBranCenterlineSource" class="query-hint">从管道中心线向外量距。</p>
            <p v-else class="query-hint" data-testid="distance-refno-box-hint">从构件包围盒表面量距，不含自身。</p>
          </template>

          <template v-else-if="draft.mode === 'range' && draft.rangeCenterSource === 'selected'">
            <div class="flex items-center gap-2">
              <button type="button" class="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm border border-border px-2 hover:bg-muted" @click="useSelection">
                <MousePointerClick class="h-3.5 w-3.5" />使用当前选中
              </button>
              <span class="min-w-0 break-words tabular-nums text-muted-foreground">{{ selectedCenterRefno || draft.refno || axes.some(axis => draft.center[axis]) ? centerSummary : '请先选择构件' }}</span>
            </div>
            <p class="query-hint" data-testid="range-selected-center-hint">从包围盒中心量距，模型未加载时从表面量距。</p>
          </template>

          <template v-if="showCoordinateInputs">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium">{{ draft.mode === 'range' && draft.rangeCenterSource === 'pick' ? '拾取点' : '中心坐标' }} (mm)</span>
              <span v-if="draft.mode === 'range' && draft.rangeCenterSource === 'pick'" class="text-muted-foreground">
                {{ canSubmit ? '切换到手输坐标可微调' : '请在模型上拾取一点' }}
              </span>
            </div>
            <div class="coordinate-fields grid grid-cols-3 gap-1.5">
              <label v-for="axis in axes" :key="axis" class="flex min-w-0 items-center rounded-sm border pl-2 focus-within:border-brand"
                :class="Number.isFinite(draft.center[axis]) ? 'border-input' : 'border-danger'">
                <span class="font-medium text-muted-foreground">{{ axis.toUpperCase() }}</span>
                <input v-model.number="draft.center[axis]" :aria-label="axis.toUpperCase()" type="number" step="any" inputmode="decimal"
                  :aria-invalid="!Number.isFinite(draft.center[axis])"
                  :readonly="draft.mode === 'range' && draft.rangeCenterSource === 'pick'"
                  class="h-7 w-full min-w-0 bg-transparent px-1.5 tabular-nums outline-none"
                  @keydown.enter.prevent="runQuery" />
              </label>
            </div>
            <p v-if="!coordinatesValid" role="alert" class="text-danger">请填写有效的 X、Y、Z 坐标</p>
          </template>
        </section>

        <section ref="radiusSection" class="space-y-2 text-xs">
          <div class="flex items-center gap-2">
            <label class="flex min-w-0 flex-1 items-center gap-2 font-medium">
              <span class="shrink-0">查询半径 (m)</span>
              <input :value="radiusInput" type="number" min="0.001" :max="DISTANCE_RADIUS_MAX_M"
                step="0.001" inputmode="decimal" data-testid="spatial-radius-input"
                :aria-invalid="!!radiusError" :aria-describedby="radiusError ? radiusErrorId : undefined"
                class="query-input min-w-0 tabular-nums" @input="onRadiusMetersNumberInput" @keydown.enter.prevent="runQuery" />
            </label>
            <button type="button" :disabled="!canSubmit || !!radiusError || isQueryBusy"
              class="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-sm bg-brand px-3 font-medium text-white hover:bg-brand/90 disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="spatial-submit" @click="runQuery">
              <Loader2 v-if="isQueryBusy" class="h-4 w-4 motion-safe:animate-spin" />
              <Search v-else class="h-4 w-4" />
              <span>{{ isQueryBusy ? statusLabel : '查询' }}</span>
            </button>
          </div>
          <p v-if="radiusError" :id="radiusErrorId" role="alert" class="text-danger">{{ radiusError }}</p>
          <div class="flex items-center gap-2">
            <input :value="radiusMetersValue" type="range" aria-label="调整半径（米）"
              :min="DISTANCE_RADIUS_MIN_M" :max="DISTANCE_RADIUS_MAX_M" :step="DISTANCE_RADIUS_STEP_M"
              data-testid="radius-slider"
              class="h-5 w-0 min-w-0 flex-1 cursor-pointer accent-brand" @input="onRadiusSliderInput" />
            <button v-for="preset in DISTANCE_RADIUS_PRESETS" :key="preset" type="button"
              class="min-h-7 shrink-0 rounded-sm border px-2 tabular-nums hover:border-brand"
              :class="!radiusError && radiusMetersValue === preset ? 'border-brand bg-brand-subtle text-brand' : 'border-border'"
              :aria-pressed="!radiusError && radiusMetersValue === preset"
              data-testid="radius-preset" @click="setRadiusMeters(preset)">
              {{ preset }} m
            </button>
          </div>
        </section>

        <section>
          <div class="flex items-center justify-between gap-1">
            <div v-if="spatialCapabilities.tree" class="query-options views" role="group" aria-label="结果视图">
              <button type="button" :aria-pressed="treeMode" :disabled="isQueryBusy" data-testid="spatial-view-tree"
                @click="setResultView('tree')">
                <ListTree class="h-3.5 w-3.5" />房间层级
              </button>
              <button type="button" :aria-pressed="!treeMode" :disabled="isQueryBusy" data-testid="spatial-view-list"
                @click="setResultView('list')">
                <List class="h-3.5 w-3.5" />构件列表
              </button>
            </div>
            <button type="button"
              class="inline-flex min-h-8 items-center gap-1 rounded-sm px-1 text-xs font-medium hover:bg-muted"
              data-testid="spatial-advanced-toggle" :aria-expanded="advancedFiltersExpanded"
              @click="advancedFiltersExpanded = !advancedFiltersExpanded">
              <SlidersHorizontal class="h-3.5 w-3.5" />更多条件
              <span v-if="filterCount" class="text-brand">{{ filterCount }}</span>
              <ChevronDown class="h-3.5 w-3.5" :class="{ 'rotate-180': advancedFiltersExpanded }" />
            </button>
          </div>
          <label v-if="treeMode && hasRoomDimension"
            class="mt-1 flex min-h-8 cursor-pointer items-center gap-2 py-1 text-xs">
            <input v-model="draft.includeIntersectingRooms" type="checkbox" class="h-4 w-4 shrink-0 accent-brand"
              data-testid="spatial-include-intersecting-rooms" aria-label="包含相交房间" :aria-describedby="intersectionsHintId" />
            <span class="shrink-0 font-medium">包含相交房间</span>
            <span :id="intersectionsHintId" class="leading-4 text-muted-foreground">即使未命中构件也显示</span>
          </label>
          <p v-if="intersectionChangePending" role="status" class="query-hint" data-testid="spatial-intersections-pending">
            选项已更改，重新查询后生效。
          </p>
          <div v-if="advancedFiltersExpanded" class="mt-2 flex flex-col gap-2 border-t border-border pt-2">
            <section>
              <div class="text-xs font-semibold text-muted-foreground">查询形状</div>
              <div class="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button"
                  class="rounded-sm border px-2.5 py-1.5 text-xs transition-colors"
                  :class="draft.shape === 'sphere' ? 'border-brand bg-brand-subtle text-brand' : 'border-border bg-background text-foreground hover:bg-muted'"
                  @click="draft.shape = 'sphere'">
                  球形
                </button>
                <button type="button"
                  class="rounded-sm border px-2.5 py-1.5 text-xs transition-colors"
                  :class="draft.shape === 'cube' ? 'border-brand bg-brand-subtle text-brand' : 'border-border bg-background text-foreground hover:bg-muted'"
                  @click="draft.shape = 'cube'">
                  立方体
                </button>
              </div>
            </section>
            <section v-if="!treeMode">
              <div class="text-xs font-semibold text-muted-foreground">结果排序</div>
              <div class="mt-2 grid grid-cols-3 gap-1.5">
                <button v-for="option in sortOptions"
                  :key="option.value"
                  type="button"
                  class="rounded-sm border px-2 py-1.5 text-[11px] transition-colors"
                  :class="draft.sortBy === option.value ? 'border-brand bg-brand-subtle text-brand' : 'border-border bg-background text-foreground hover:bg-muted'"
                  :title="option.hint"
                  :data-testid="`spatial-sort-${option.value}`"
                  @click="setSortBy(option.value)">
                  {{ option.label }}
                </button>
              </div>
              <p v-if="showNameSortApproxHint" class="mt-1 text-[11px] text-muted-foreground" data-testid="spatial-sort-name-hint">
                仅本页补全名称，跨页按类型和编号排序。
              </p>
            </section>
            <label v-if="!treeMode" class="text-xs text-muted-foreground">
              <span class="mb-1 block">每页数量</span>
              <input v-model.number="draft.limit"
                type="number"
                min="1"
                step="1"
                data-testid="spatial-page-limit"
                class="h-8 w-full rounded-sm border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-brand"
                :class="pageLimitValid ? 'border-border' : 'border-danger/60'" />
              <span v-if="!pageLimitValid" class="mt-1 block text-[11px] text-danger" data-testid="spatial-page-limit-hint">
                请输入正整数
              </span>
            </label>
            <label class="text-xs text-muted-foreground">
              <span class="mb-1 block">构件类型（逗号分隔）</span>
              <input v-model="draft.nounText"
                type="text"
                placeholder="如 PIPE,EQUI"
                class="h-8 w-full rounded-sm border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-brand" />
            </label>
            <div v-if="hasRoomDimension" class="text-xs text-muted-foreground" data-testid="room-filter">
              <div class="mb-1 flex items-center justify-between">
                <span>房间筛选</span>
                <div v-if="roomsReady" class="flex items-center gap-2 text-[11px]">
                  <button type="button"
                    class="text-muted-foreground transition-colors hover:text-brand disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="roomActionBusy"
                    data-testid="room-use-selected"
                    title="添加所选构件所在的房间"
                    @click="useSelectedRefnoRooms">
                    添加所在房间
                  </button>
                  <span class="text-muted-foreground">·</span>
                  <button type="button"
                    class="text-muted-foreground transition-colors hover:text-brand disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="draft.rooms.length === 0"
                    data-testid="room-clear"
                    @click="clearRooms">
                    清空
                  </button>
                </div>
              </div>
              <div v-if="roomsLoading" class="text-xs text-muted-foreground" data-testid="room-filter-loading">
                正在加载房间…
              </div>
              <div v-else-if="!roomsReady" class="flex items-start justify-between gap-2 rounded-sm border border-border bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground" data-testid="room-filter-unavailable">
                <span>{{ roomStatusMessage(roomsStatus.status, roomsStatus.reason) }}</span>
                <button v-if="roomsStatus.status === 'error'"
                  type="button"
                  class="shrink-0 text-muted-foreground hover:text-brand"
                  data-testid="room-filter-retry"
                  @click="retryLoadRooms">
                  重试
                </button>
              </div>
              <template v-else>
                <div v-if="draft.rooms.length > 0" class="mb-1.5 flex flex-wrap gap-1.5" data-testid="room-selected">
                  <span v-for="room in draft.rooms"
                    :key="room.refno"
                    class="inline-flex max-w-full items-center gap-1 break-all rounded-sm border border-brand bg-brand-subtle px-2 py-1 text-xs text-brand"
                    :title="room.refno"
                    data-testid="room-chip"
                    :data-room-refno="room.refno">
                    {{ roomChipLabel(room) }}
                    <button type="button" class="rounded-full hover:bg-background/60" :aria-label="`移除房间 ${roomChipLabel(room)}`" @click="removeRoom(room.refno)">
                      <X class="h-3 w-3" />
                    </button>
                  </span>
                </div>
                <div class="relative">
                  <input v-model="roomSearchText"
                    type="text"
                    :placeholder="roomOptions.length > 0 ? `房间号或名称（共 ${roomOptions.length} 间）` : '暂无房间'"
                    :disabled="roomOptions.length === 0 || roomActionBusy"
                    data-testid="room-search-input" aria-label="按房间号或名称筛选"
                    class="h-8 w-full rounded-sm border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-brand disabled:cursor-not-allowed disabled:opacity-50"
                    @focus="roomSearchFocused = true"
                    @blur="roomSearchFocused = false"
                    @keydown.enter.prevent="submitRoomSearch" />
                  <ul v-if="showRoomDropdown"
                    class="absolute z-20 mt-1 max-h-44 w-full overflow-y-auto rounded-sm border border-border bg-background py-1 shadow-lg"
                    data-testid="room-options">
                    <li v-for="option in filteredRoomOptions" :key="option.refno">
                      <button type="button"
                        class="flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-[11px] text-foreground hover:bg-muted"
                        data-testid="room-option"
                        :data-room-refno="option.refno"
                        @mousedown.prevent="pickRoomOption(option)">
                        <span class="truncate">
                          <span class="font-mono font-medium text-foreground">{{ option.roomNum }}</span>
                          <span v-if="option.name && option.name !== option.roomNum" class="ml-1 text-muted-foreground">{{ option.name }}</span>
                        </span>
                        <span class="shrink-0 font-mono text-[11px] text-muted-foreground">{{ option.refno }}</span>
                      </button>
                    </li>
                  </ul>
                </div>
                <p class="mt-1 text-[11px] text-muted-foreground">
                  留空查全部，多选时匹配任一房间。<span v-if="draft.rooms.length && treeMode && draft.includeIntersectingRooms">相交检测只查所选房间。</span>
                  <span v-if="roomsStatus.status === 'degraded'">{{ roomStatusMessage(roomsStatus.status, roomsStatus.reason) }}</span>
                </p>
              </template>
            </div>
            <div v-if="hasSpecDimension" class="text-xs text-muted-foreground" data-testid="spec-filter">
              <div class="mb-1 flex items-center justify-between">
                <span>专业筛选</span>
                <div class="flex items-center gap-2 text-[11px]">
                  <button type="button"
                    class="text-muted-foreground transition-colors hover:text-brand disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="allSpecSelected"
                    data-testid="spec-select-all"
                    @click="selectAllSpecs">
                    全选
                  </button>
                  <span class="text-muted-foreground">·</span>
                  <button type="button"
                    class="text-muted-foreground transition-colors hover:text-brand disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="draft.specValues.length === 0"
                    data-testid="spec-clear"
                    @click="clearSpecs">
                    清空
                  </button>
                </div>
              </div>
              <div class="flex flex-wrap gap-1.5">
                <button v-for="spec in specOptions"
                  :key="spec.value"
                  type="button"
                  class="inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-[11px] transition-colors"
                  :class="selectedSpecValues.has(spec.value)
                    ? 'border-brand bg-brand-subtle text-brand'
                    : 'border-border bg-background text-foreground hover:bg-muted'"
                  :title="spec.fullLabel"
                  data-testid="spec-chip"
                  :data-spec-value="spec.value"
                  :aria-pressed="selectedSpecValues.has(spec.value)"
                  @click="toggleSpecValue(spec.value)">
                  <span class="inline-block h-2 w-2 rounded-full"
                    :style="{ backgroundColor: getSpecBadgeStyle(spec.value).fg }"
                    aria-hidden="true" />
                  {{ spec.label }}
                </button>
              </div>
              <p class="mt-1 text-[11px] text-muted-foreground">
                留空查全部专业。
              </p>
            </div>
            <label class="text-xs text-muted-foreground">
              <span class="mb-1 block" data-testid="spatial-keyword-label">{{ keywordLabel }}</span>
              <input v-model="draft.keyword"
                type="text"
                :placeholder="keywordPlaceholder"
                data-testid="spatial-keyword-input"
                class="h-8 w-full rounded-sm border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-brand" />
            </label>
            <div class="flex flex-wrap gap-1.5">
              <label class="inline-flex min-h-6 items-center gap-1 text-xs text-foreground">
                <input v-model="draft.onlyLoaded" type="checkbox" />
                <span>仅看已加载</span>
              </label>
              <label class="inline-flex min-h-6 items-center gap-1 text-xs text-foreground">
                <input v-model="draft.onlyVisible" type="checkbox" />
                <span>仅看当前可见</span>
              </label>
              <label class="inline-flex min-h-6 items-center gap-1 text-xs text-foreground">
                <input v-model="draft.includeNegative" type="checkbox" data-testid="include-negative-checkbox" />
                <span>显示负实体</span>
              </label>
            </div>
          </div>
        </section>

        <div v-if="error" role="alert" class="break-words rounded-sm bg-danger-subtle px-2.5 py-2 text-xs text-danger">
          {{ error }}
        </div>
        <p v-if="!resultSet && !isQueryBusy && !error" class="border-t border-border pt-3 text-xs leading-5 text-muted-foreground">
          {{ summaryText }}
        </p>
        <p v-if="isSearching" role="status" class="border-t border-border py-3 text-center text-xs text-muted-foreground">{{ statusLabel }}</p>
        <section v-if="resultSet && !isSearching" class="-mx-3 border-t border-border" aria-label="查询结果">
          <div class="px-3 pt-2">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-[13px] font-semibold">查询结果</h3>
              <span class="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground" :title="resultDetailLine">
                {{ resultSet.request.mode === 'range' ? '范围' : '周边' }} · {{ formatMeters(resultSet.request.radius / METERS_TO_MM) }} m
              </span>
              <button type="button" class="shrink-0 rounded-sm px-1 py-1 text-xs text-brand hover:bg-muted"
                data-testid="spatial-results-toggle" :aria-expanded="resultsExpanded" @click="resultsExpanded = !resultsExpanded">
                {{ resultsExpanded ? '收起结果' : '查看结果' }}
              </button>
            </div>
            <p v-if="treeStats" class="mt-1 text-[13px] font-medium tabular-nums" data-testid="spatial-tree-summary" aria-live="polite">
              {{ treeStats.roomCount }} 间房 · {{ treeStats.specCount }} 个专业 · {{ treeStats.unitCount }} 个最小交付单元
            </p>
            <p class="mt-1 text-xs leading-5 tabular-nums text-muted-foreground" data-testid="spatial-summary" role="status">
              {{ summaryText }}
            </p>
            <div v-if="!treeResult && resultDetailLine" class="mt-0.5 truncate text-xs text-muted-foreground" :title="resultDetailLine">
              <span>{{ resultBreakdownParts }}</span>
              <span v-if="resultCenterText" data-testid="spatial-result-center">{{ resultBreakdownParts ? ' · ' : '' }}{{ resultCenterText }}</span>
            </div>

            <!-- 结果动作：一排图标（PR-B2 剪辑）。加载未加载 · 全显 / 全隐 · 隔离 / 恢复 · 复制（二选）· 清空；每个带 title -->
            <div class="mt-2 flex items-center gap-0.5" data-testid="spatial-result-actions">
              <span v-if="roomOnlyView" class="flex-1 text-xs text-muted-foreground" role="status">
                {{ roomActionHint }}
              </span>
              <template v-else>
                <button type="button"
                  class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="resultActionsDisabled"
                  :title="loadUnloadedTitle"
                  :aria-label="loadUnloadedTitle"
                  data-testid="spatial-load-unloaded"
                  @click="loadUnloadedResults">
                  <Download class="h-4 w-4" />
                </button>
                <span class="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
                <button type="button" class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" :disabled="resultActionsDisabled" title="全部显示" aria-label="全部显示" @click="showAll">
                  <Eye class="h-4 w-4" />
                </button>
                <button type="button" class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" :disabled="resultActionsDisabled" title="全部隐藏" aria-label="全部隐藏" @click="hideAll">
                  <EyeOff class="h-4 w-4" />
                </button>
                <span class="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
                <button type="button" class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" :disabled="resultActionsDisabled" title="隔离结果" aria-label="隔离结果" @click="isolateAll">
                  <Focus class="h-4 w-4" />
                </button>
              </template>
              <button type="button" class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="恢复场景" aria-label="恢复场景" @click="restoreAll">
                <RotateCcw class="h-4 w-4" />
              </button>
              <span v-if="!roomOnlyView" class="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
              <div v-if="!roomOnlyView" class="relative">
                <button type="button"
                  class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                  :class="copyMenuOpen ? 'bg-muted text-foreground' : ''"
                  :disabled="resultActionsDisabled"
                  title="复制构件编号"
                  aria-label="复制构件编号"
                  :aria-expanded="copyMenuOpen"
                  data-testid="copy-refnos-menu"
                  @click="copyMenuOpen = !copyMenuOpen">
                  <Copy class="h-4 w-4" />
                </button>
                <div v-if="copyMenuOpen && !resultActionsDisabled"
                  class="absolute right-0 top-full z-10 mt-1 flex min-w-[9rem] flex-col rounded-sm border border-border bg-background py-1 text-xs text-foreground shadow-lg"
                  data-testid="copy-refnos-options">
                  <button v-if="!treeResult"
                    type="button"
                    class="px-3 py-1.5 text-left hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="pagedResultItems.length === 0"
                    data-testid="copy-current-page-refnos"
                    @click="copyCurrentPageRefnos">
                    本页 <span class="font-mono text-muted-foreground">{{ pagedResultItems.length }}</span>
                  </button>
                  <button type="button"
                    class="px-3 py-1.5 text-left hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="resultActionsDisabled"
                    data-testid="copy-all-returned-refnos"
                    @click="copyAllReturnedRefnos">
                    {{ copyScopeText }} <span class="font-mono text-muted-foreground">{{ allMatchedRefnos.length }}</span>
                  </button>
                </div>
              </div>
              <div v-if="!roomOnlyView" class="flex-1" />
              <button type="button" class="rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-danger" title="清空" aria-label="清空" @click="clearResults">
                <Eraser class="h-4 w-4" />
              </button>
            </div>
            <div v-if="copyStatus" class="mt-1 text-[11px] text-success">
              {{ copyStatus }}
            </div>
          </div>

          <div v-if="resultsExpanded && resultSet?.warnings.length" class="space-y-1.5 border-b border-border px-3 py-2">
            <div v-for="warning in resultSet.warnings"
              :key="warning"
              class="rounded-sm border border-warning/30 bg-warning-subtle px-2 py-1 text-xs leading-5 text-foreground">
              {{ warning }}
            </div>
          </div>

          <div v-if="resultsExpanded && resultSet && resultSet.items.length > 0 && !treeResult" class="border-b border-border px-3 py-2">
            <div class="flex items-center gap-2">
              <button type="button" class="flex min-h-7 flex-1 items-center gap-1.5 text-xs font-medium hover:text-brand"
                data-testid="spatial-room-list-toggle" :aria-expanded="roomListExpanded" @click="roomListExpanded = !roomListExpanded">
                <ChevronDown class="h-3.5 w-3.5 text-muted-foreground" :class="{ '-rotate-90': !roomListExpanded }" />
                本页所在房间
                <span v-if="roomListExpanded" role="status" class="font-normal text-muted-foreground">
                  {{ roomListLoading ? '正在查询…' : roomListRows.length ? roomListRows.length + ' 间' : roomListError ? '' : '未查到归属' }}
                </span>
              </button>
              <button v-if="roomListExpanded" type="button" class="min-h-7 px-1 text-xs text-brand hover:underline disabled:opacity-50"
                :disabled="roomListLoading" @click="refreshRoomList">
                {{ roomListError ? '重试' : '刷新' }}
              </button>
            </div>
            <template v-if="roomListExpanded">
              <p v-if="roomListError" role="alert" class="px-2 py-1 text-xs text-warning">{{ roomListError }}</p>
              <div v-if="roomListRows.length" class="mt-1 max-h-40 divide-y divide-border overflow-y-auto">
                <div v-for="room in roomListRows" :key="room.roomRefno"
                  class="flex items-center gap-2 py-1.5 text-xs" data-testid="spatial-room-row">
                  <button type="button" class="min-w-0 flex-1 text-left hover:text-brand"
                    :title="[room.name, room.roomType, room.desc].filter(Boolean).join(' · ')" @click="openRoomInfo(room)">
                    <span class="block truncate font-medium">{{ room.name }}</span>
                    <span class="block truncate text-muted-foreground">{{ [room.roomRefno, room.desc].filter(Boolean).join(' · ') }}</span>
                  </button>
                  <span class="shrink-0 tabular-nums text-muted-foreground">{{ room.count }} 项</span>
                  <button type="button" class="min-h-7 shrink-0 px-1 text-brand hover:underline"
                    :aria-label="'显示房间 ' + room.name" @click="showRoomModel(room)">
                    显示
                  </button>
                </div>
              </div>
            </template>
          </div>

          <div v-if="resultsExpanded && resultSet && resultSet.items.length === 0 && !isQueryBusy && !treeResult" class="px-3 py-6 text-center text-xs text-muted-foreground">
            {{ resultTotalPages > 1 ? '本页没有符合条件的构件，请翻页查看。' : '未找到匹配构件' }}
          </div>

          <div v-if="resultsExpanded && !treeResult && (resultSet.items.length > 0 || resultTotalPages > 1)"
            class="flex flex-wrap items-center justify-between gap-y-1 border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
            <div v-if="resultSet.localOnly" data-testid="spatial-local-only-hint">
              本地扫描（仅已加载构件）· 共 {{ resultSet.total }} 项 · 不分页
            </div>
            <div v-else-if="sceneFilteredList">本页筛选后 {{ resultSet.items.length }} 项</div>
            <div v-else>
              每页 {{ resultSet.perPage }} 项 · 当前 {{ resultPageStart }}-{{ resultPageEnd }} / {{ resultSet.total }}
            </div>
            <div v-if="!resultSet.localOnly && resultTotalPages > 1" class="flex items-center gap-1.5">
              <button type="button"
                class="rounded-sm border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="isQueryBusy || currentResultPage <= 1"
                data-testid="spatial-result-page-prev"
                @click="setResultPage(currentResultPage - 1)">
                上一页
              </button>
              <span class="font-mono text-foreground">第 {{ currentResultPage }} / {{ resultTotalPages }} 页</span>
              <button type="button"
                class="rounded-sm border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="isQueryBusy || !resultSet.hasMore"
                data-testid="spatial-result-page-next"
                @click="setResultPage(currentResultPage + 1)">
                下一页
              </button>
            </div>
          </div>

          <!-- 覆盖面：一句灰字，悬停看全文（PR-B2 剪辑；改前两行长句） -->
          <div v-if="resultsExpanded && resultSet.coverage === 'global-tree' && !roomOnlyView"
            class="flex items-center gap-1 px-3 py-1.5 text-xs text-muted-foreground"
            data-testid="spatial-coverage-hint"
            :title="coverageHint">
            <Info class="h-3 w-3 shrink-0" />
            <span v-if="hasRoomIntersections">包含构件所属房间和与范围相交的房间</span>
            <span v-else>仅含已生成模型的构件<span v-if="treeResult">，按所属房间分组</span></span>
          </div>

          <!-- 树和列表各自有独立的计数与批量操作范围。 -->
          <div v-if="resultsExpanded && treeResult" class="px-2 pb-2" data-testid="spatial-tree-panel">
            <SpatialResultTree ref="resultTreePanel" :key="treeRevision" :tree="treeResult" :resume-expansion="resultSet.resumeExpansion"
              :leaf-errors="treeLeafErrors"
              :source-refno="resultSet.request.mode === 'distance' ? resultSet.request.refno : undefined"
              :items="resultSet?.items ?? []"
              :active-refno="activeResultRefno"
              :selected-room-refno="getGlobalSelectedRefno()"
              :busy="isQueryBusy"
              @annotate="annotatePipeDistance"
              @focus="focusItem"
              @toggle-visible="toggleVisibility"
              @load="loadTreeNode"
              @show-only="showOnlyRefnos"
              @isolate="isolateRefnos"
              @expand="expandTreeLeaves"
              @select-room="setGlobalSelectedRefno"
              @focus-tube="focusTreeTube"
              @toggle-tube-visible="toggleTreeTubeVisibility" />
          </div>

          <div v-if="resultsExpanded && resultSet && resultSet.items.length > 0 && canToggleGroupDimension && !treeResult"
            class="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground"
            data-testid="spatial-group-dimension">
            <span>结果分组</span>
            <div class="inline-flex rounded-sm border border-border bg-background p-0.5">
              <button v-for="option in GROUP_DIMENSION_OPTIONS"
                :key="option.value"
                type="button"
                class="rounded px-2 py-0.5 text-[11px] transition-colors"
                :class="groupDimension === option.value ? 'bg-brand-subtle text-brand' : 'text-muted-foreground hover:bg-muted'"
                :data-testid="`spatial-group-dimension-${option.value}`"
                :aria-pressed="groupDimension === option.value"
                @click="setGroupDimension(option.value)">
                {{ option.label }}
              </button>
            </div>
          </div>

          <div v-if="resultsExpanded && resultSet && resultSet.items.length > 0 && !treeResult" class="px-3 py-2.5">
            <div v-for="group in displayGroups" :key="`${group.kind}:${group.key}`" class="mb-3 last:mb-0" data-testid="spatial-result-group">
              <div class="mb-1.5 flex items-center justify-between">
                <div>
                  <div class="text-xs font-semibold text-muted-foreground" data-testid="spatial-result-group-title">
                    {{ group.label }}
                  </div>
                  <div class="mt-0.5 text-[11px] text-muted-foreground">{{ group.count }} 项</div>
                </div>
                <div class="flex items-center gap-1.5">
                  <button type="button"
                    class="rounded-sm border border-border px-2 py-1 text-[11px] text-foreground hover:bg-background disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="isQueryBusy"
                    data-testid="spatial-result-group-load"
                    @click="loadDisplayGroup(group)">
                    加载本{{ groupUnitLabel }}
                  </button>
                  <button type="button"
                    class="rounded-sm border border-border px-2 py-1 text-[11px] text-foreground hover:bg-background"
                    data-testid="spatial-result-group-show-only"
                    @click="showOnlyDisplayGroup(group)">
                    仅显示本{{ groupUnitLabel }}
                  </button>
                </div>
              </div>

              <!-- 构件行：一行一个（PR-B2 剪辑；改前 3 行卡片 + 3 个 chip）——名字（没有才 refno）· noun · 距离，未加载灰字；refno / 名字 / 状态进 title -->
              <div class="space-y-0.5">
                <div v-for="item in group.items"
                  :key="item.refno"
                  class="flex items-center gap-1 rounded-sm px-1.5 py-1 transition-colors"
                  :class="activeResultRefno === item.refno ? 'bg-brand-subtle' : 'hover:bg-muted'"
                  data-testid="spatial-result-row"
                  :data-refno="item.refno">
                  <button type="button"
                    class="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs"
                    :class="item.loaded ? 'text-foreground' : 'text-muted-foreground'"
                    :title="resultItemTitle(item)"
                    @click="focusItem(item)">
                    <span class="truncate" :class="hasDisplayName(item) ? '' : 'font-mono text-[11px]'">{{ hasDisplayName(item) ? item.name : item.refno }}</span>
                    <span class="shrink-0 text-[11px] text-muted-foreground">{{ nounLabel(item.noun) || '未知类型' }}</span>
                    <span v-if="item.distance !== null" class="shrink-0 text-[11px] tabular-nums text-muted-foreground">{{ formatDistance(item.distance) }}</span>
                  </button>
                  <button v-if="item.loaded" type="button"
                    class="shrink-0 rounded-sm p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    :aria-label="(item.visible ? '隐藏 ' : '显示 ') + item.refno"
                    :title="item.visible ? '隐藏' : '显示'"
                    @click.stop="toggleVisibility(item)">
                    <Eye v-if="item.visible" class="h-3.5 w-3.5" />
                    <EyeOff v-else class="h-3.5 w-3.5" />
                  </button>
                  <button type="button"
                    class="shrink-0 rounded-sm p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    :title="item.loaded ? '飞行定位' : '加载并定位'"
                    :aria-label="(item.loaded ? '飞行定位 ' : '加载并定位 ') + item.refno"
                    data-testid="locate-spatial-result"
                    :data-refno="item.refno"
                    @click.stop="focusItem(item)">
                    <ArrowUpRight v-if="item.loaded" class="h-3.5 w-3.5" />
                    <Download v-else class="h-3.5 w-3.5" />
                  </button>
                  <button v-if="canAnnotatePipeDistance(item)"
                    type="button"
                    class="shrink-0 rounded-sm p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    title="净距标注" :aria-label="'标注到 ' + item.refno + ' 的净距'"
                    @click.stop="annotatePipeDistance(item)">
                    <Ruler class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
        <div v-if="clearanceStore.records.value.length || clearanceStore.persistenceError.value" class="text-xs text-muted-foreground" data-testid="clearance-persistence-status">
          {{ clearanceStore.persistenceLabel.value }}
          <span v-if="clearanceStore.persistenceError.value" class="text-danger">：{{ clearanceStore.persistenceError.value }}</span>
          <button v-if="clearanceStore.persistenceError.value || clearanceStore.persistenceLabel.value.includes('未落盘')" type="button" class="ml-2 rounded border px-2 py-1" @click="clearanceStore.persistRecords()">重试保存</button>
        </div>
        <section v-if="clearanceStore.records.value.length" class="border-t border-border pt-2" data-testid="saved-clearance-records">
          <div class="mb-2 text-xs font-semibold">已保存净距</div>
          <div v-for="record in clearanceStore.records.value" :key="record.id" class="flex flex-wrap items-center gap-1.5 border-t border-border py-2 text-xs">
            <div class="min-w-0 flex-1">
              <div class="truncate font-mono" :title="`${record.inputs.sourceRefno} → ${record.inputs.targetRefno}`">{{ record.inputs.sourceRefno }} → {{ record.inputs.targetRefno }}</div>
              <div>{{ record.pipeRow ? `${computationMethodLabel(record.provenance.method)} ${pipeRowValueText(record)}` : record.snapshot ? `${Math.round(record.snapshot.distanceM * 1000)} mm` : '无距离结果' }} · {{ clearanceStore.getMissingReason?.(record.id) ? `模型已变更，结果已过期 · ${clearanceStore.getMissingReason(record.id)}` : record.status === 'current' ? '当前计算' : record.status === 'stale' ? '结果已过期，请重算' : '重算失败，保留旧值' }}</div>
            </div>
            <button type="button" class="rounded border px-2 py-1" data-testid="locate-clearance-record" title="加载并定位两个构件" @click="locateClearanceRecord(record)">定位</button>
            <button type="button" :disabled="clearanceStore.isComputing.value || !!clearanceStore.getMissingReason?.(record.id) || !!record.pipeRow || record.provenance.method === 'parallel-centerline'" :title="clearanceStore.getMissingReason?.(record.id) ? clearanceStore.getMissingReason(record.id)! : record.pipeRow ? '请在“管道距离 → 连排相邻”中重测' : record.provenance.method === 'parallel-centerline' ? '请在“测量 → 管间中心距”中重测' : '按最新模型重测'" class="rounded border px-2 py-1 disabled:opacity-50" @click="clearanceStore.recompute(record.id)">重算</button>
            <button type="button" class="rounded border px-2 py-1" @click="clearanceStore.toggleHidden(record.id)">{{ clearanceStore.hiddenIds.value.has(record.id) ? '显示' : '隐藏' }}</button>
            <button type="button" class="rounded border px-2 py-1" @click="clearanceStore.removeRecord(record.id)">移除</button>
          </div>
          <p v-if="clearanceStore.lastError.value" class="text-xs text-danger">{{ modelOperationError(clearanceStore.lastError.value, '净距计算失败') }}</p>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';

import {
  ArrowUpRight, ChevronDown, Copy, Download, Eraser, Eye, EyeOff, Focus, Info, List, ListTree, Loader2, MapPinned,
  Maximize2, Minus, MousePointerClick, Radar, RotateCcw, Ruler, Scan, ScanSearch, Search, SlidersHorizontal, X,
} from 'lucide-vue-next';

import SpatialResultTree from './SpatialResultTree.vue';

import type { SpatialTreeTubeNode, SpatialTreeUnitNode } from '@/api/genModelSpatialApi';
import type { ClearanceRecord } from '@/clearance/domain/clearanceRecord';
import type {
  SpatialQueryGroupDimension,
  SpatialQueryMode,
  SpatialQueryResultItem,
  SpatialQueryRoomOption,
  SpatialQuerySortBy,
  SpatialResultView,
} from '@/types/spatialQuery';

import { pipeRowValueText } from '@/clearance/adapters/pipeRowRecords';
import { formatClearanceToast } from '@/clearance/composables/useComponentToWallClearance';
import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import { computationMethodLabel } from '@/composables/measurementMethodLabel';
import { confirmSpatialLoad } from '@/composables/spatialBatch';
import { roomSearchMatches, summarizeSpatialTree } from '@/composables/spatialTree';
import { findNounByRefnoAcrossAllDbnos } from '@/composables/useDbnoInstancesDtxLoader';
import { getGlobalSelectedRefno, setGlobalSelectedRefno } from '@/composables/useSelectionStore';
import { useSpatialQuery } from '@/composables/useSpatialQuery';
import { showModelByRefnosWithAck } from '@/composables/useViewerContext';
import { emitToast } from '@/ribbon/toastBus';
import {
  SITE_SPEC_OPTIONS_WITH_UNKNOWN,
  getSpecBadgeStyle,
  getSpecValueShortName,
} from '@/types/spec';
import { modelOperationError, roomStatusMessage } from '@/utils/modelOperationError';
import { nounLabel } from '@/utils/propertyDisplay';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
}>();

const spatialQuery = useSpatialQuery();
const clearanceStore = useClearanceStore();
const {
  draft,
  status,
  error,
  resultSet,
  activeResultRefno,
  selectedCenterRefno,
  canSubmit,
  hasValidPageLimit,
  spatialCapabilities,
  roomOptions,
  roomsStatus,
  groupDimension,
  setGroupDimension,
  loadRoomOptions,
  addRooms,
  removeRoom,
  clearRooms,
  addRoomsByNumber,
  applySelectedRefnoRooms,
  roomsOf,
  roomAttributes,
  setMode: setSpatialQueryMode,
  applyCurrentSelection,
  startPickCenter,
  pickingCenter,
  cancelPickCenter,
  submitQuery,
  requeryResults,
  clearResults,
  activateResult,
  countLoadTargets,
  loadResults,
  showOnlySpecGroup,
  showOnlyDbnumGroup,
  showOnlyRefnos,
  isolateRefnos,
  expandTreeLeaves,
  treeLeafErrors,
  focusTreeTube,
  toggleTreeTubeVisible,
  toggleResultVisible,
  setAllResultsVisible,
  isolateResults,
  restoreScene,
} = spatialQuery;

const axes = ['x', 'y', 'z'] as const;
const coordinatesValid = computed(() => axes.every(axis => Number.isFinite(draft.center[axis])));
const sourceId = useId();
const radiusErrorId = useId();
const intersectionsHintId = useId();
const scrollEl = ref<HTMLElement | null>(null);
const radiusSection = ref<HTMLElement | null>(null);
const originCollapsed = ref(false);
const treeRevision = ref(0);
const resultTreePanel = ref<InstanceType<typeof SpatialResultTree> | null>(null);
const treeMode = computed(() => spatialCapabilities.value.tree && draft.resultView !== 'list');
const filterCount = computed(() => [
  draft.rooms.length, draft.specValues.length, draft.nounText.trim(), draft.keyword.trim(),
  draft.onlyLoaded, draft.onlyVisible, draft.includeNegative, draft.shape !== 'sphere',
].filter(Boolean).length);
const isSearching = computed(() => ['resolving-center', 'querying-local', 'querying-server', 'merging-results'].includes(status.value));
/** 结果始终按上一次提交的快照展示，改草稿不会改动已查范围。 */
const treeResult = computed(() => resultSet.value?.tree ?? null);
const treeStats = computed(() => treeResult.value ? summarizeSpatialTree(treeResult.value) : null);
const originText = computed(() => {
  const request = resultSet.value?.request;
  if (!request) return '';
  if (request.refno) return `${request.centerSource === 'bran_centerline' ? '管道中心线' : '构件'} · ${request.refno}`;
  const { x, y, z } = request.center;
  const source = request.centerSource === 'selected' ? '选中中心' : request.centerSource === 'pick' ? '拾取点' : '中心';
  return `${source} · ${[x, y, z].map(formatCenterCoordinate).join(', ')} mm`;
});

/** 树节点「加载」：节点下全部构件，跟分组按钮一样超阈值先确认。 */
function loadTreeNode(refnos: string[], label: string) {
  if (refnos.length === 0) return;
  runAfterLargeBatchConfirm({ refnos, flyTo: true }, `「加载」（${label}）`);
}

/**
 * 当前源有没有专业维度：legacy 一直有，gen-model-v1 自 2026-09-20 起也有（服务端按 SITE 名派生，ADR 0067）；
 * 没有就收起专业过滤 / 「按专业」排序，结果只能按库（dbnum）分组。
 */
const hasSpecDimension = computed(() => spatialCapabilities.value.specValues);
/** 两维都在才画「按专业 | 按库」切换（Q11 (b)）：专业维度 + 服务端给了 `dbnumGroups`（gen-model-v1）；只剩一维就按那一维。 */
const canToggleGroupDimension = computed(() => hasSpecDimension.value && (resultSet.value?.dbnumGroups?.length ?? 0) > 0);
const groupByDbnum = computed(() => groupDimension.value === 'dbnum' || !hasSpecDimension.value);
const groupDimensionLabel = computed(() => (groupByDbnum.value ? '按库' : '按专业'));
const groupUnitLabel = computed(() => (groupByDbnum.value ? '库' : '专业'));
const GROUP_DIMENSION_OPTIONS: { value: SpatialQueryGroupDimension; label: string }[] = [
  { value: 'spec', label: '按专业' },
  { value: 'dbnum', label: '按库' },
];

// ---- 房间过滤（ADR 0067，Q4 / Q5 / Q12）----

/** 源认房间过滤才画这一块（legacy 不画）；服务端此刻能不能看 `roomsStatus`。 */
const hasRoomDimension = computed(() => spatialCapabilities.value.rooms);
const roomsReady = computed(() => roomsStatus.value.status === 'ready' || roomsStatus.value.status === 'degraded');
const roomsLoading = computed(() => roomsStatus.value.status === 'loading' || roomsStatus.value.status === 'idle');
const roomSearchText = ref('');
const roomSearchFocused = ref(false);
const roomActionBusy = ref(false);
const ROOM_OPTION_LIMIT = 50;
const selectedRoomRefnos = computed(() => new Set(draft.rooms.map((room) => room.refno)));
/** 下拉候选：按房间号 / 名称 / refno 包含匹配（大小写不敏感），已选的不再列，最多 50 条。 */
const filteredRoomOptions = computed<SpatialQueryRoomOption[]>(() => {
  const needle = roomSearchText.value;
  const out: SpatialQueryRoomOption[] = [];
  for (const option of roomOptions.value) {
    if (selectedRoomRefnos.value.has(option.refno)) continue;
    if (!roomSearchMatches(needle, option.roomNum, option.name, option.refno)) continue;
    out.push(option);
    if (out.length >= ROOM_OPTION_LIMIT) break;
  }
  return out;
});
const showRoomDropdown = computed(() => roomSearchFocused.value && roomsReady.value && filteredRoomOptions.value.length > 0);

function roomChipLabel(room: { refno: string; roomNum: string; name: string | null }): string {
  if (room.roomNum) return room.name && room.name !== room.roomNum ? `${room.roomNum} · ${room.name}` : room.roomNum;
  return room.name || room.refno;
}

function pickRoomOption(option: SpatialQueryRoomOption): void {
  addRooms([{ refno: option.refno, roomNum: option.roomNum, name: option.name }]);
  roomSearchText.value = '';
}

/** 回车：先精确匹配房间号（同号多间全选并提示）；没匹配到而下拉里只剩一条就取它。 */
async function submitRoomSearch(): Promise<void> {
  const text = roomSearchText.value.trim();
  if (!text) return;
  roomActionBusy.value = true;
  try {
    const result = await addRoomsByNumber(text);
    if (result.added.length > 0) {
      roomSearchText.value = '';
      if (result.duplicated.length > 0) {
        emitToast({
          level: 'info',
          message: `房间号 ${result.duplicated.join('、')} 对应多间房，已全部选中`,
        });
      }
      return;
    }
    if (filteredRoomOptions.value.length === 1) {
      pickRoomOption(filteredRoomOptions.value[0]!);
      return;
    }
    if (result.missing.length > 0) {
      emitToast({ level: 'warning', message: `未找到房间号 ${result.missing.join('、')}` });
    }
  } finally {
    roomActionBusy.value = false;
  }
}

async function useSelectedRefnoRooms(): Promise<void> {
  roomActionBusy.value = true;
  try {
    const result = await applySelectedRefnoRooms();
    if (result.error) {
      emitToast({ level: 'warning', message: modelOperationError(result.error, '无法获取构件所在房间') });
      return;
    }
    if (result.added.length === 0) {
      emitToast({ level: 'info', message: `${result.refno} 所在房间已选中` });
    }
  } finally {
    roomActionBusy.value = false;
  }
}

function retryLoadRooms(): void {
  void loadRoomOptions({ force: true });
}

// 抽屉打开 / 源切到认房间的，拉一次在册清单（已 ready 不重拉）。
watch(
  () => [props.open, hasRoomDimension.value] as const,
  ([open, supported]) => {
    if (open && supported) void loadRoomOptions();
  },
  { immediate: true },
);
/** 关键字文案随源切：legacy 服务端按 Refno / Noun / 名称匹配，gen-model-v1 只按 Refno / Noun（名称只对本页补，全集不匹配）。 */
const keywordLabel = '关键词';
const keywordPlaceholder = computed(() => (
  spatialCapabilities.value.keywordMatchesName ? '编号、类型或名称' : '编号或类型'
));
/** 「每页数量」是否可用：清空 / 非正整数时输入框标红、提交按钮灰掉（store 的 canSubmit 同一口径）。 */
const pageLimitValid = hasValidPageLimit;

const METERS_TO_MM = 1000;
const DISTANCE_RADIUS_MIN_M = 0.1;
const DISTANCE_RADIUS_MAX_M = 100;
const DISTANCE_RADIUS_STEP_M = 0.1;
const DISTANCE_RADIUS_PRESETS = [1, 5, 10, 50] as const;

const isQueryBusy = computed(() => isSearching.value || ['loading-model-for-result', 'loading-results-batch', 'flying-to-result'].includes(status.value));
const specOptions = computed(() => {
  const resultSpecOptions = resultSet.value?.filterOptions?.specValues ?? [];
  if (resultSpecOptions.length === 0) return SITE_SPEC_OPTIONS_WITH_UNKNOWN;
  return resultSpecOptions.map((option) => {
    const fallback = SITE_SPEC_OPTIONS_WITH_UNKNOWN.find((item) => item.value === option.value);
    return {
      value: option.value,
      label: `${fallback?.label ?? getSpecValueShortName(option.value)}(${option.count})`,
      fullLabel: `${fallback?.fullLabel ?? option.label}，${option.count} 项`,
    };
  });
});
const selectedSpecValues = computed(() => new Set(draft.specValues));
const copyStatus = ref<string | null>(null);
const isMiniMode = ref(false);
const advancedFiltersExpanded = ref(false);
const resultsExpanded = ref(false);
watch(() => resultSet.value?.request, (request) => {
  if (!request) {
    originCollapsed.value = false;
    resultsExpanded.value = false;
    return;
  }
  treeRevision.value += 1;
  if (treeResult.value) {
    resultsExpanded.value = true;
    const sameSource = request.centerSource === (draft.mode === 'range' ? draft.rangeCenterSource : draft.distanceCenterSource);
    const sameOrigin = request.refno
      ? request.refno.replace('/', '_') === draft.refno.replace('/', '_')
      : axes.every(axis => draft.center[axis] === request.center[axis]);
    originCollapsed.value = request.mode === draft.mode && sameSource && sameOrigin;
    advancedFiltersExpanded.value = false;
    void nextTick(() => {
      const viewport = scrollEl.value;
      const radius = radiusSection.value;
      if (!viewport || !radius) return;
      viewport.scrollTop = 0;
      // 矮屏先露出第一间房，向上滚动仍可编辑起点。
      if (originCollapsed.value && viewport.clientHeight > 0 && viewport.clientHeight < 540) {
        viewport.scrollTop = radius.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 10;
      }
    });
  } else {
    originCollapsed.value = false;
  }
}, { immediate: true });

watch(() => draft.mode, () => {
  originCollapsed.value = false;
  if (resultSet.value?.request.mode !== draft.mode) resultsExpanded.value = false;
});
const roomListExpanded = ref(false);
const roomListLoading = ref(false);
const roomListError = ref<string | null>(null);
const roomListRows = ref<SpatialRoomListRow[]>([]);
let roomListSeq = 0;

type SpatialRoomListRow = {
  roomRefno: string;
  name: string;
  roomType: string;
  desc: string;
  count: number;
  sourceRefnos: string[];
};

const allSpecSelected = computed(() => draft.specValues.length === specOptions.value.length);
const radiusMetersValue = computed(() => Number((draft.radius / METERS_TO_MM).toFixed(3)));
const radiusMetersText = computed(() => formatMeters((resultSet.value?.request.radius ?? draft.radius) / METERS_TO_MM));
const modeLabel = computed(() => ((resultSet.value?.request.mode ?? draft.mode) === 'range' ? '查看范围' : '查看周边物项'));
// 让空串、负数和越界值保留在输入框中供修正，不能沿用上一次有效半径提交。
const radiusInput = ref(String(radiusMetersValue.value));
watch(() => draft.radius, () => { radiusInput.value = String(radiusMetersValue.value); }, { flush: 'sync' });
const radiusError = computed(() => {
  const value = Number(radiusInput.value);
  if (!Number.isFinite(value) || value < 0.001 || value > DISTANCE_RADIUS_MAX_M) return '半径应为 0.001 至 100 米';
  if (Math.abs(value * METERS_TO_MM - Math.round(value * METERS_TO_MM)) > 1e-7) return '半径最多保留三位小数';
  return '';
});

function formatMeters(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value - Math.round(value)) < 0.0001) return String(Math.round(value));
  return value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

function setRadiusMeters(value: number): void {
  radiusInput.value = String(value);
  if (!radiusError.value) draft.radius = Math.round(value * METERS_TO_MM);
}

function selectAllSpecs(): void {
  draft.specValues = specOptions.value.map((option) => option.value);
}

function clearSpecs(): void {
  draft.specValues = [];
}

/** 按专业 / 按库的小计，不带「共 N 项」（那句在摘要第一行）：`4 未知 · 1051 仪表` / `5 库24381 · 3 库24383` */
const resultBreakdownParts = computed<string>(() => {
  if (!resultSet.value) return '';
  const parts = !groupByDbnum.value
    ? resultSet.value.groups
      .filter((group) => group.count > 0)
      .map((group) => `${group.count} ${getSpecValueShortName(group.specValue)}`)
    : (resultSet.value.dbnumGroups ?? [])
      .filter((group) => group.count > 0)
      .map((group) => `${group.count} 库${group.dbnum}`);
  return parts.join(' · ');
});

/** 摘要第二行全文（title 用）：小计 + 查询中心 */
const resultDetailLine = computed<string>(() => [resultBreakdownParts.value, resultCenterText.value].filter(Boolean).join(' · '));

const intersectionChangePending = computed(() => treeMode.value && !!treeResult.value && !isSearching.value
  && !!resultSet.value?.request.includeIntersectingRooms !== !!draft.includeIntersectingRooms);
const roomOnlyResult = computed(() => !!treeResult.value && !!resultSet.value?.request.includeIntersectingRooms
  && !treeResult.value.total_count && !treeResult.value.total_tube_count);
const roomOnlyView = computed(() => roomOnlyResult.value || resultTreePanel.value?.visibleIntersectionCount != null);
const roomActionHint = computed(() => {
  const count = resultTreePanel.value?.visibleIntersectionCount;
  if (count === 0) return '当前筛选没有匹配的房间';
  if (count && !roomOnlyResult.value) return `当前显示 ${count} 间，点击房间可查看属性`;
  return treeStats.value?.roomCount ? '点击房间可查看属性' : '';
});
const hasRoomIntersections = computed(() => ['complete', 'partial'].includes(treeResult.value?.room_intersections ?? ''));
const coverageHint = computed(() => {
  if (hasRoomIntersections.value) return '「仅范围相交」表示本次结果中该房间没有构件或直管。跨房构件在总计中只算一次。';
  return treeResult.value ? '跨房构件在各房间分别显示，总数只计一次。' : '若缺少构件，请先显示该构件再查询。';
});

/** 结果动作里的「复制」是一个按钮点开二选（本页 / 全部），这是它的开合；结果集一换就收起 */
const copyMenuOpen = ref(false);
watch(resultSet, () => {
  copyMenuOpen.value = false;
  copyStatus.value = null;
});

/** 「加载剩余构件」的语义：树态没有页，补整棵树里没加载的；平铺态只补本页 */
const partialTree = computed(() => treeResult.value && !treeResult.value.leaves_inline && !resultSet.value?.fullMatches);
const loadUnloadedTitle = computed(() => {
  if (!treeResult.value) return '加载剩余构件（本页）';
  if (partialTree.value) return '加载剩余构件（已读取的明细）';
  if (resultSet.value?.fullMatches?.truncated) return '加载剩余构件（已获取的编号）';
  return '加载剩余构件（全部）';
});

/** store 把没名字的构件 `name` 填成 refno 本身；这种不算「有名字」，行上仍显 refno */
function hasDisplayName(item: SpatialQueryResultItem): boolean {
  return Boolean(item.name && item.name !== item.refno);
}

/** 构件行 title：名字（有才有）· refno · noun · 距离 · 未加载（没加载才有） */
function resultItemTitle(item: SpatialQueryResultItem): string {
  return [
    hasDisplayName(item) ? item.name : null,
    item.refno,
    item.noun && item.noun !== 'UNKNOWN' ? item.noun : '未知类型',
    item.distance !== null ? formatDistance(item.distance) : null,
    item.loaded ? null : '未加载',
  ].filter(Boolean).join(' · ');
}

const showCoordinateInputs = computed(() => {
  return (draft.mode === 'range' && (draft.rangeCenterSource === 'coordinates' || draft.rangeCenterSource === 'pick'))
    || (draft.mode === 'distance' && draft.distanceCenterSource === 'coordinates');
});

/** 距离查询里以 refno 为源的两档（按包围盒 / 沿管道中心线）共用同一块「起始物项」输入。 */
const isRefnoDistanceSource = computed(() =>
  draft.mode === 'distance' && (draft.distanceCenterSource === 'refno' || draft.distanceCenterSource === 'bran_centerline'),
);
const isBranCenterlineSource = computed(() => draft.mode === 'distance' && draft.distanceCenterSource === 'bran_centerline');

// 数据源不支持中心线时按钮消失，残留的选择退回「通过编号」，免得提交被服务端拒绝
watch(
  () => [spatialCapabilities.value.branCenterline, draft.distanceCenterSource] as const,
  ([supported, source]) => {
    if (!supported && source === 'bran_centerline') {
      draft.distanceCenterSource = 'refno';
    }
  },
  { immediate: true },
);

/**
 * 坐标格清空时 `v-model.number` 会把 `''` 原样写进草稿（Vue 的 `looseToNumber` 转不动就回原字符串），
 * 直接 `toFixed` 会让整段摘要渲染抛错；非有限数一律显示「—」，`canSubmit` 另有 `Number.isFinite` 守着不会发坏请求。
 */
function formatCenterCoordinate(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(Number(value.toFixed(2))) : '—';
}

const centerSummary = computed(() => {
  // 选中的 PIPE / ZONE 这类没加载几何的 owner：查看器解不出盒，查询时发 refno 由服务端按其整体盒解中心
  if (draft.mode === 'range' && draft.rangeCenterSource === 'selected' && selectedCenterRefno.value) {
    return `${selectedCenterRefno.value} · 模型未加载，查询时计算中心`;
  }
  return `${formatCenterCoordinate(draft.center.x)}, ${formatCenterCoordinate(draft.center.y)}, ${formatCenterCoordinate(draft.center.z)}`;
});

const centerSourceLabels = new Map([
  ['selected', '选中构件'], ['pick', '拾取点'], ['coordinates', '输入坐标'],
  ['refno', '构件编号'], ['bran_centerline', '管道中心线'], ['world_transform', '世界坐标'],
  ['point_input', '指定点'], ['refno_aabb_center', '包围盒中心'], ['position', '构件位置'],
]);

const resultCenterText = computed(() => {
  const center = resultSet.value?.center;
  if (!center) return '';
  const refno = center.refno ? ` · ${center.refno}` : '';
  const label = centerSourceLabels.get(center.source);
  return `中心 ${center.x.toFixed(0)}, ${center.y.toFixed(0)}, ${center.z.toFixed(0)}${label ? ' · ' + label : ''}${refno}`;
});

const statusLabel = computed(() => {
  switch (status.value) {
    case 'resolving-center':
      return '解析中心点…';
    case 'querying-local':
      return '扫描已加载模型…';
    case 'querying-server':
      return '查询空间索引…';
    case 'merging-results':
      return '合并结果…';
    case 'loading-model-for-result':
      return '加载模型…';
    case 'loading-results-batch':
      return '批量加载模型…';
    case 'flying-to-result':
      return '定位结果…';
    default:
      return '处理中…';
  }
});

const sceneFilteredList = computed(() => {
  const result = resultSet.value;
  return result && !result.localOnly && !result.tree && (result.request.filters.onlyLoaded || result.request.filters.onlyVisible);
});

const summaryText = computed(() => {
  if (!resultSet.value) {
    return treeMode.value
      ? '按房间、专业和最小交付单元分组，无需预选房间。'
      : `结果${groupDimensionLabel.value}分组。`;
  }
  // 树态（ADR 0068）：全集一次给、按 refno 去重、不分页——没有「当前页」；跨房构件只算一次。
  // 直段（方案 B）另说一句「M 段直管」——不是构件、不进「共 N 项」，服务端没给（老构建）就不说。
  if (resultSet.value.tree) {
    const { total, loadedCount, tree } = resultSet.value;
    const parts = [!total && (tree.total_tube_count || roomOnlyResult.value) ? '0 个构件' : `共 ${total} 项（去重）`];
    if (tree.total_tube_count) parts.push(`${tree.total_tube_count} 段直管`);
    if (!roomOnlyResult.value && treeStats.value?.intersectionOnlyCount) parts.push(`${treeStats.value.intersectionOnlyCount} 间仅范围相交`);
    if (treeStats.value?.unassignedCount) parts.push(`${treeStats.value.unassignedCount} 项未归属`);
    if (tree.leaves_inline && loadedCount) parts.push(`已加载 ${loadedCount} 项`);
    return parts.join(' · ');
  }
  if (sceneFilteredList.value) return `筛选前共 ${resultSet.value.total} 项，本页符合条件 ${resultSet.value.items.length} 项`;
  return `共 ${resultSet.value.total} 项，当前页 ${resultSet.value.returnedCount} 项，已加载 ${resultSet.value.loadedCount} 项，未加载 ${resultSet.value.unloadedCount} 项`;
});

const resultTotalPages = computed(() => {
  return resultSet.value?.totalPages ?? 1;
});

const currentResultPage = computed(() => {
  return resultSet.value?.page ?? 1;
});

const pagedResultItems = computed(() => {
  return resultSet.value?.items ?? [];
});

const allReturnedRefnos = computed(() => {
  return uniqueRefnosInOrder(resultSet.value?.items ?? []);
});

/** 「复制 · 全部」：整个命中集合（跨页，取回了全集才有），取不到时退回已返回的条目（树态两者相同） */
const allMatchedRefnos = computed(() => {
  const full = resultSet.value?.fullMatches?.refnos;
  return full ?? allReturnedRefnos.value;
});

const resultActionsDisabled = computed(() => isQueryBusy.value || roomOnlyView.value || !allMatchedRefnos.value.length);
watch(resultActionsDisabled, disabled => {
  if (disabled) copyMenuOpen.value = false;
});

const copyScopeText = computed(() => {
  if (partialTree.value) return '已读取的明细';
  if (resultSet.value?.fullMatches?.truncated) return '已获取的编号';
  if (treeResult.value) return '全部（去重）';
  return resultTotalPages.value > 1 && !resultSet.value?.fullMatches ? '本页命中' : '全部命中';
});

/** 结果区的一组：按专业（`key` = spec_value）或按库（`key` = dbnum），由 `groupDimension` 决定（Q11）。 */
type DisplayGroup = {
  kind: 'spec' | 'dbnum';
  key: number;
  label: string;
  count: number;
  items: SpatialQueryResultItem[];
};

/** 没有库号的条目（legacy 结果、占位项）归到这一组，避免按库分组时把它们丢掉。 */
const UNKNOWN_DBNUM_KEY = -1;

const displayGroups = computed<DisplayGroup[]>(() => {
  const byDbnum = groupByDbnum.value;
  const keyOf = (item: SpatialQueryResultItem): number =>
    byDbnum ? (typeof item.dbnum === 'number' ? item.dbnum : UNKNOWN_DBNUM_KEY) : item.specValue;

  const grouped = new Map<number, SpatialQueryResultItem[]>();
  for (const item of pagedResultItems.value) {
    const key = keyOf(item);
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }

  // 分组小计取服务端的全量计数，条目仍只列当前页，否则小计和「共 N 项」对不上。
  const globalCounts = new Map<number, number>(
    byDbnum
      ? (resultSet.value?.dbnumGroups ?? []).map((group) => [group.dbnum, group.count])
      : (resultSet.value?.groups ?? []).map((group) => [group.specValue, group.count]),
  );

  // 全量命中里存在、但当前页没有条目的组也要露出组头（含小计与批量按钮），
  // 否则翻页时整组"消失"，用户会以为该专业 / 该库没有命中。
  for (const key of globalCounts.keys()) {
    if (!grouped.has(key)) {
      grouped.set(key, []);
    }
  }

  return Array.from(grouped.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([key, items]) => ({
      kind: byDbnum ? 'dbnum' as const : 'spec' as const,
      key,
      label: byDbnum
        ? (key === UNKNOWN_DBNUM_KEY ? '库未知' : `库 ${key}`)
        : (items[0]?.specName ?? getSpecValueShortName(key)),
      count: globalCounts.get(key) ?? items.length,
      items,
    }));
});

const resultPageStart = computed(() => {
  const result = resultSet.value;
  if (!result || result.items.length === 0) return 0;
  return (result.page - 1) * result.perPage + 1;
});

const resultPageEnd = computed(() => {
  const result = resultSet.value;
  if (!result || result.items.length === 0) return 0;
  return resultPageStart.value + result.items.length - 1;
});

function attrText(attrs: Record<string, unknown>, key: string): string {
  const value = attrs[key] ?? attrs[key.toUpperCase()] ?? attrs[key.toLowerCase()];
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** 房间解析的并发上限：每个条目至少一发 `room-tree/ancestors`，不限并发时一页 100 项就是 100 个并发请求。 */
const ROOM_RESOLVE_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(items: T[], seq: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(ROOM_RESOLVE_CONCURRENCY, items.length) }, async () => {
    while (seq === roomListSeq && next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 当前页条目所在的房间。两步：先只解归属（每项一发 `roomsOf`，不取属性）按房间去重，再每个房间取一次属性——
 * 改前每项各打一发 ancestors + 一发 `pdmsGetUiAttr`、不去重、不限并发，一页 N 项就是 2×N 个并发请求。
 * 归属与属性都经当前数据源（legacy 走旧后端 room-tree / 属性接口，gen-model-v1 走 `e3d.room.lookup` / `element/attributes`，ADR 0067 Q7）；
 * 一个构件横跨几间房就在几间房里各计一次。在册清单里有的房间先拿清单的房间号 / 名字。
 */
async function refreshRoomList() {
  roomListSeq += 1;
  const seq = roomListSeq;
  roomListResolvedKey = null;
  const items = resultSet.value?.items ?? [];
  roomListRows.value = [];
  roomListError.value = null;
  if (items.length === 0) return;

  roomListLoading.value = true;
  try {
    const grouped = new Map<string, SpatialRoomListRow>();
    let failed = 0;
    const resolved = await mapWithConcurrency(items, seq, async (item) => {
      try {
        return {
          item,
          rooms: await roomsOf(item.refno),
        };
      } catch {
        failed += 1;
        return {
          item,
          rooms: [] as string[],
        };
      }
    });
    if (seq !== roomListSeq) return;

    for (const { item, rooms: itemRooms } of resolved) {
      for (const roomRefno of new Set(itemRooms)) {
        const existing = grouped.get(roomRefno);
        if (existing) {
          existing.count += 1;
          existing.sourceRefnos.push(item.refno);
        } else {
          const option = roomOptions.value.find((candidate) => candidate.refno === roomRefno);
          grouped.set(roomRefno, {
            roomRefno,
            name: option?.name || option?.roomNum || roomRefno,
            roomType: 'ROOM',
            desc: '',
            count: 1,
            sourceRefnos: [item.refno],
          });
        }
      }
    }

    const rooms = Array.from(grouped.values());
    await mapWithConcurrency(rooms, seq, async (room) => {
      try {
        const attrResp = await roomAttributes(room.roomRefno);
        if (!attrResp.success) return;
        const attrs = attrResp.attrs ?? {};
        room.roomType = attrText(attrs, 'TYPE') || 'ROOM';
        room.desc = attrText(attrs, 'DESC') || attrText(attrs, 'DESCRIPTION');
        room.name = attrResp.full_name || attrText(attrs, 'NAME') || room.name;
      } catch {
        // 属性取不到就只显示清单里的名字 / 房间 refno
      }
    });
    if (seq !== roomListSeq) return;

    if (failed) roomListError.value = String(failed) + ' 项房间归属查询失败，结果可能不完整。';
    roomListResolvedKey = roomListKey.value;
    roomListRows.value = rooms.sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    if (seq !== roomListSeq) return;
    roomListError.value = modelOperationError(e, '无法获取房间清单');
    roomListRows.value = [];
  } finally {
    if (seq === roomListSeq) {
      roomListLoading.value = false;
    }
  }
}

// 树的各层已经包含归属。列表解析只对已展开的平铺页执行。
const roomListKey = computed(() => treeResult.value ? '' : (resultSet.value?.items ?? []).map((item) => item.refno).join('|'));
/** 已经为哪一份结果解析过房间；结果一变就作废 */
let roomListResolvedKey: string | null = null;

// 仅在明确展开「本页所在房间」时逐项查询。收起、翻页或离开面板即停止派发后续请求。
watch(
  () => [roomListKey.value, props.open && !isMiniMode.value && resultsExpanded.value && roomListExpanded.value] as const,
  ([key, expanded]) => {
    if (!expanded || !key || key !== roomListResolvedKey) {
      roomListSeq += 1;
      roomListLoading.value = false;
    }
    if (key !== roomListResolvedKey) {
      roomListRows.value = [];
      roomListError.value = null;
      roomListResolvedKey = null;
    }
    if (!key) roomListExpanded.value = false;
    if (expanded && key && key !== roomListResolvedKey) void refreshRoomList();
  },
);
onBeforeUnmount(() => { roomListSeq += 1; });

/** 房间行：选中房间构件（属性面板据此显示它的属性）。旧后端的「房型房间信息」面板 2026-09-20 随 legacy 退役。 */
function openRoomInfo(room: SpatialRoomListRow) {
  setGlobalSelectedRefno(room.roomRefno);
}

/** 房间行「显示」：按 refno 经数据源加载房间模型并飞过去（与退役前 `useRoomInfoPanel.showRoomModel` 同一条加载路）。 */
function showRoomModel(room: SpatialRoomListRow) {
  void (async () => {
    setGlobalSelectedRefno(room.roomRefno);
    const result = await showModelByRefnosWithAck({
      refnos: [room.roomRefno],
      flyTo: true,
      timeoutMs: 20_000,
      ensureViewerReady: true,
    });
    if (result.error || result.fail.length > 0) {
      emitToast({ message: modelOperationError(result.error || result.fail[0]?.error, `房间 ${room.roomRefno} 加载失败`), level: 'error' });
    }
  })();
}

function closePanel() {
  emit('update:open', false);
}

function toggleMiniMode() {
  if (isMiniMode.value) dragPos.value = null;
  isMiniMode.value = !isMiniMode.value;
}

// 拖拽：标题栏按下后捕获 pointer，容器从 right/top 定位切到 left/top 绝对坐标，限制在父容器内
const drawerEl = ref<HTMLElement | null>(null);
const dragPos = ref<{ left: number; top: number } | null>(null);

// 缩放视口、展开结果或还原迷你窗后，标题和关闭按钮仍在画布内。
watch(drawerEl, (el, _previous, onCleanup) => {
  const parent = el?.offsetParent;
  if (!el || !parent || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => {
    const pos = dragPos.value;
    if (!pos) return;
    const left = Math.min(pos.left, Math.max(0, parent.clientWidth - el.offsetWidth));
    const top = Math.min(pos.top, Math.max(0, parent.clientHeight - el.offsetHeight));
    if (left !== pos.left || top !== pos.top) dragPos.value = { left, top };
  });
  observer.observe(el);
  observer.observe(parent);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

function onHeaderPointerDown(e: PointerEvent) {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
  const el = drawerEl.value;
  if (!el) return;
  const header = e.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  const parent = el.offsetParent as HTMLElement | null;
  const parentRect = parent?.getBoundingClientRect()
    ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const startX = e.clientX;
  const startY = e.clientY;
  const startLeft = rect.left - parentRect.left;
  const startTop = rect.top - parentRect.top;
  header.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => {
    dragPos.value = {
      left: Math.min(Math.max(0, startLeft + ev.clientX - startX), Math.max(0, parentRect.width - rect.width)),
      top: Math.min(Math.max(0, startTop + ev.clientY - startY), Math.max(0, parentRect.height - rect.height)),
    };
  };
  const stop = () => {
    header.removeEventListener('pointermove', move);
    header.removeEventListener('pointerup', stop);
    header.removeEventListener('pointercancel', stop);
  };
  header.addEventListener('pointermove', move);
  header.addEventListener('pointerup', stop);
  header.addEventListener('pointercancel', stop);
}

function expandFromMiniMode() {
  dragPos.value = null;
  isMiniMode.value = false;
}

// 翻页沿用上一次结果的请求（已解出的中心 / refno / 过滤条件），不按此刻的选中重解中心，失败也不清掉已有页
function setResultPage(page: number) {
  if (!Number.isFinite(page)) return;
  const nextPage = Math.min(Math.max(Math.floor(page), 1), resultTotalPages.value);
  if (nextPage === currentResultPage.value || isQueryBusy.value) return;
  void requeryResults({ page: nextPage });
}

const ALL_SORT_OPTIONS: { value: SpatialQuerySortBy; label: string; hint: string }[] = [
  { value: 'distanceAsc', label: '按距离', hint: '由近及远' },
  { value: 'specThenDistance', label: '按专业', hint: '先按专业分组，组内由近及远' },
  { value: 'nameAsc', label: '按名称', hint: '按构件名称升序' },
];
const NAME_SORT_APPROX_HINT = '本页补全名称，跨页按类型和编号排序';

/**
 * 没有专业维度的源不给「按专业」这一档；「按名称」在 gen-model-v1 不按名称排全集（spec §4.13：服务端按 noun / refno
 * 近似排、只为本页补名字），tooltip 与按钮下方的提示据 `nameSortExact` 切。
 */
const sortOptions = computed(() => {
  const options = hasSpecDimension.value ? ALL_SORT_OPTIONS : ALL_SORT_OPTIONS.filter((option) => option.value !== 'specThenDistance');
  if (spatialCapabilities.value.nameSortExact) return options;
  return options.map((option) => (option.value === 'nameAsc' ? { ...option, hint: NAME_SORT_APPROX_HINT } : option));
});
const showNameSortApproxHint = computed(() => draft.sortBy === 'nameAsc' && !spatialCapabilities.value.nameSortExact);

function setSortBy(sortBy: SpatialQuerySortBy) {
  if (draft.sortBy === sortBy) return;
  draft.sortBy = sortBy;
  // 排序在服务端于分页前完成，改了就必须回到第一页重查，否则页码对应的是旧顺序；
  // 沿用上一次结果的请求只换排序，不按此刻的选中重解中心。
  if (resultSet.value && !treeResult.value && !isQueryBusy.value) {
    void requeryResults({ sortBy });
  }
}

async function setResultView(view: SpatialResultView) {
  if (treeMode.value === (view === 'tree') || isQueryBusy.value) return;
  draft.resultView = view;
  if (!resultSet.value || resultSet.value.request.mode !== draft.mode) return;
  // 视图切换沿用已提交的查询快照，不把新选择、编辑中的半径混进来。
  resultsExpanded.value = true;
  const editingOrigin = !originCollapsed.value;
  const editingFilters = advancedFiltersExpanded.value;
  await requeryResults({ resultView: view });
  if (editingOrigin) originCollapsed.value = false;
  if (editingFilters) advancedFiltersExpanded.value = true;
}

function runQuery() {
  if (!canSubmit.value || radiusError.value || isQueryBusy.value) return;
  advancedFiltersExpanded.value = false;
  resultsExpanded.value = false;
  void submitQuery();
}

function useSelection() {
  applyCurrentSelection();
}

watch(() => props.open && draft.mode === 'range', (active) => {
  if (!active && pickingCenter.value) cancelPickCenter();
});
onBeforeUnmount(() => { if (pickingCenter.value) cancelPickCenter(); });

function startPick() {
  advancedFiltersExpanded.value = false;
  startPickCenter();
}

/**
 * Distance 模式下从 viewer 当前选中拾取 Refno。
 * 复用 applyCurrentSelection 获取 refno，但保持 distanceCenterSource='refno' 不变。
 * applyCurrentSelection 会把 rangeCenterSource 改为 'selected'，在 distance 模式下无副作用（UI 走 distanceCenterSource）。
 */
function pickRefnoFromSelection() {
  applyCurrentSelection();
}

function onRadiusSliderInput(event: Event) {
  const target = event.target as HTMLInputElement;
  const value = Number(target.value);
  if (Number.isFinite(value)) {
    setRadiusMeters(value);
  }
}

function onRadiusMetersNumberInput(event: Event) {
  const target = event.target as HTMLInputElement;
  radiusInput.value = target.value;
  if (!radiusError.value) draft.radius = Math.round(Number(target.value) * METERS_TO_MM);
}

function toggleSpecValue(specValue: number) {
  const next = new Set(draft.specValues);
  if (next.has(specValue)) {
    next.delete(specValue);
  } else {
    next.add(specValue);
  }
  draft.specValues = Array.from(next).sort((a, b) => a - b);
}

function focusItem(item: SpatialQueryResultItem) {
  if (!isQueryBusy.value) void activateResult(item);
}

function toggleVisibility(item: SpatialQueryResultItem) {
  toggleResultVisible(item);
}

/** 直段行的眼睛（逐段，T4）：对象没装进场景时 store 回 `'tube-not-loaded'`，提示先加载所属 BRAN。 */
function toggleTreeTubeVisibility(unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode) {
  const result = toggleTreeTubeVisible(unit, tube);
  if (result === 'tube-not-loaded') {
    emitToast({ level: 'info', message: '请先加载所属管道，再切换直段显隐' });
  }
}

function normalizePipeDistanceRefno(refno: string): string {
  return String(refno || '').trim().replace(/\//g, '_');
}

function canAnnotatePipeDistance(item: SpatialQueryResultItem): boolean {
  // 净距由 gen-model `surface-clearance` 用两侧真实网格精算（任意 noun 都收，`target_kind=any`），
  // 所以这里不限制 noun，只要源 / 目标都是 refno 且不同。
  if (resultSet.value?.request.mode !== 'distance') return false;
  const sourceRefno = normalizePipeDistanceRefno(resultSet.value.request.refno ?? '');
  const targetRefno = normalizePipeDistanceRefno(item.refno);
  return !!sourceRefno && !!targetRefno && sourceRefno !== targetRefno;
}

/**
 * 「净距标注」：源 refno × 这一行的目标 → `useClearanceStore.compute`（外表面到外表面精算，
 * 计划 `docs/plans/2026-09-17-component-to-wall-surface-clearance-plan.md` §6.3 Q8 (c)）。
 * 结果由外部尺寸源 `clearance` 画出，不再进 `usePipeDistanceStore`（那条打的 legacy
 * `/api/space/nearest-points` 已经不在跑）。
 */
async function annotatePipeDistance(item: SpatialQueryResultItem) {
  const sourceRefno = normalizePipeDistanceRefno(resultSet.value?.request.refno ?? '');
  const targetRefno = normalizePipeDistanceRefno(item.refno);
  if (!sourceRefno || !targetRefno || sourceRefno === targetRefno) return;
  clearanceStore.showAnnotations.value = true;
  const record = await clearanceStore.compute({ sourceRefno, targetRefno, targetKind: 'any' });
  if (!record) {
    emitToast({ message: modelOperationError(clearanceStore.lastError.value, '净距计算失败'), level: 'error' });
    return;
  }
  emitToast({ message: formatClearanceToast(record), level: record.snapshot ? 'success' : 'warning' });
}

/**
 * 净距记录「定位」（#63 验收）：两侧构件一起加载高亮并飞到整组包围盒（与房间行「显示」同一条加载路）。
 * 平行直段记录的 `inputs` 是直段锚 refno（`A~B` 形式，场景解不出构件），可加载的实体 refno
 * 在 `provenance` 的 operand 里；构件级记录两侧 operand 与 inputs 本来就是同一个 refno。
 */
function locateClearanceRecord(record: ClearanceRecord) {
  void (async () => {
    const refnos = [...new Set([
      record.provenance.source.refno || record.inputs.sourceRefno,
      record.provenance.target.refno || record.inputs.targetRefno,
    ])].filter(Boolean);
    if (refnos.length === 0) {
      emitToast({ level: 'warning', message: '净距记录缺少构件编号，无法定位' });
      return;
    }
    clearanceStore.showAnnotations.value = true;
    clearanceStore.setActive(record.id);
    setGlobalSelectedRefno(refnos[0]!);
    const result = await showModelByRefnosWithAck({
      refnos,
      flyTo: true,
      highlight: true,
      timeoutMs: 20_000,
      ensureViewerReady: true,
    });
    if (result.error || result.fail.length === refnos.length) {
      emitToast({ message: modelOperationError(result.error || result.fail[0]?.error, '净距记录定位失败'), level: 'error' });
    }
  })();
}

function showAll() {
  setAllResultsVisible(true);
}

function hideAll() {
  setAllResultsVisible(false);
}

function isolateAll() {
  isolateResults();
}

function restoreAll() {
  restoreScene();
}

/** 等待确认期间可能切换查询，或有新记录进入缓存。 */
function runAfterLargeBatchConfirm(options: Parameters<typeof loadResults>[0], what: string): void {
  const request = resultSet.value?.request;
  const signal = spatialQuery.currentQuerySignal();
  const stale = () => resultSet.value?.request !== request || isQueryBusy.value;
  void confirmSpatialLoad(what, () => countLoadTargets(options), stale, signal).then((confirmed) => {
    if (confirmed && !signal?.aborted && !stale()) void loadResults(options);
  });
}

/**
 * 「加载剩余构件」（PR-B2 把「加载当前页」与「只加载未加载」并成这一个）：树态没有页，补整棵树里没加载的；
 * 平铺态只补本页没加载的（改前「只加载未加载」跨页取全集，1387 项那次点下去 3 分钟没回来——要整批就把每页数量调大）。
 */
function loadUnloadedResults() {
  const options = treeResult.value
    ? { onlyUnloaded: true, flyTo: true }
    : { pages: 'current' as const, onlyUnloaded: true, flyTo: true };
  runAfterLargeBatchConfirm(options, '「加载剩余构件」');
}

function loadDisplayGroup(group: DisplayGroup) {
  if (group.kind === 'dbnum' && group.key === UNKNOWN_DBNUM_KEY) return;
  const options = group.kind === 'dbnum' ? { dbnum: group.key, flyTo: true } : { specValue: group.key, flyTo: true };
  runAfterLargeBatchConfirm(options, `「加载本${groupUnitLabel.value}」（${group.label}）`);
}

function showOnlyDisplayGroup(group: DisplayGroup) {
  if (group.kind === 'dbnum') {
    if (group.key === UNKNOWN_DBNUM_KEY) return;
    showOnlyDbnumGroup(group.key);
    return;
  }
  showOnlySpecGroup(group.key);
}

function formatDistance(distance: number) {
  return `${formatMeters(distance / METERS_TO_MM)} m`;
}

function uniqueRefnosInOrder(items: SpatialQueryResultItem[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const refno = String(item.refno || '').trim();
    if (!refno || seen.has(refno)) continue;
    seen.add(refno);
    out.push(refno);
  }
  return out;
}

async function copyRefnos(refnos: string[], label: string) {
  const text = refnos.join('\n');
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copyStatus.value = `已复制${label}构件编号 ${refnos.length} 个`;
  } catch {
    copyStatus.value = null;
    error.value = '复制失败，请检查剪贴板权限';
  }
}

function copyCurrentPageRefnos() {
  copyMenuOpen.value = false;
  void copyRefnos(uniqueRefnosInOrder(pagedResultItems.value), '当前页');
}

/** 「全部」：整个命中集合（取回了全集才是跨页的），树态 = 整棵树去重 */
function copyAllReturnedRefnos() {
  copyMenuOpen.value = false;
  void copyRefnos(allMatchedRefnos.value, treeResult.value ? '' : '命中');
}

function setMode(mode: SpatialQueryMode) {
  if (draft.mode !== mode) setSpatialQueryMode(mode);
  else originCollapsed.value = false;
}
</script>

<style scoped>
@media (pointer: coarse) {
  [data-testid="spatial-result-actions"] button { min-height: 36px; min-width: 34px; }
}
[data-testid="spatial-result-actions"] button:disabled { @apply cursor-not-allowed opacity-40; }
[data-testid="spatial-result-actions"] button:focus-visible { @apply outline-none ring-2 ring-inset ring-brand; }
.spatial-drawer {
  right: 8px;
  top: 8px;
  width: 356px;
  max-width: calc(100% - 16px);
  max-height: calc(100% - 16px);
  border: 1px solid var(--workbench-line);
  border-radius: 3px;
  box-shadow: 0 3px 13px rgb(23 45 67 / 24%);
  color: var(--workbench-ink);
  font-variant-numeric: tabular-nums;
  container-type: inline-size;
}
.spatial-drawer.is-mini { width: 260px; }
.spatial-drawer > header { background: var(--workbench-surface); }
.query-scroll { scrollbar-width: thin; scrollbar-color: #a8b7c6 transparent; }
.spatial-drawer :deep(button:focus-visible),
.spatial-drawer :deep(input:focus-visible) {
  outline: 2px solid var(--workbench-blue);
  outline-offset: -2px;
}
.spatial-drawer input::placeholder { color: var(--workbench-muted); opacity: 1; }
.drawer-tool { @apply inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground; }
.query-options { @apply flex items-stretch text-xs; }
.query-options button {
  @apply inline-flex min-h-7 flex-1 items-center justify-center gap-1 whitespace-nowrap border border-border px-2 font-medium text-foreground hover:bg-muted disabled:cursor-wait;
}
.query-options button + button { margin-left: -1px; }
.query-options button:first-child { border-radius: 2px 0 0 2px; }
.query-options button:last-child { border-radius: 0 2px 2px 0; }
.query-options button[aria-pressed="true"] { @apply relative border-brand bg-brand-subtle text-brand; }
.modes { border-bottom: 1px solid var(--workbench-line); }
.modes button { border: 0; border-bottom: 2px solid transparent; font-size: 13px; }
.modes button[aria-pressed="true"] { background: transparent; border-bottom-color: var(--workbench-blue); }
.views button { min-height: 26px; }
.spatial-drawer .query-input {
  @apply h-7 w-full rounded-sm bg-background px-2 text-xs text-foreground;
  border: 1px solid #b7c4d1;
}
.spatial-drawer .query-input[aria-invalid="true"] { @apply border-danger; }
.query-hint { font-size: 12px; line-height: 1.5; color: var(--workbench-muted); }
@container (max-width: 336px) {
  .coordinate-fields { grid-template-columns: minmax(0, 1fr); }
  .coordinate-fields label { padding-inline: 10px 2px; }
  .coordinate-fields label span { width: 1.25rem; }
  .coordinate-fields input { font-size: 13px; }
  .query-options button { gap: 3px; padding-inline: 4px; }
  .sources button { flex: 1 1 auto; white-space: normal; line-height: 1.3; }
  [data-testid="spatial-submit"] { padding-inline: 8px; }
  [data-testid="spatial-submit"] svg { display: none; }
  [data-testid="saved-clearance-records"] .min-w-0 { flex-basis: 100%; }
}
@container (max-width: 302px) {
  .views button svg, [data-testid="spatial-advanced-toggle"] svg:first-child { display: none; }
  [data-testid="radius-preset"] { padding-inline: 4px; }
}
@container (max-width: 260px) {
  .query-options button svg, [data-testid="radius-slider"] { display: none; }
  [data-testid="radius-preset"] { flex: 1; padding-inline: 2px; }
}
</style>
