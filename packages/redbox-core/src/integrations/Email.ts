// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import { type Observable, from, firstValueFrom, lastValueFrom } from 'rxjs';
import { settleLegacyHookResult } from '../action-execution/legacy-result.js';
import _ from 'lodash';
import type { EmailNotificationConfig } from '../config/emailnotification.config.js';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { metTriggerCondition } from '../utilities/metTriggerCondition.js';
import { recordServiceChronicle } from '../utilities/serviceChronicle.js';
// removed deprecated rxjs/add/operator imports; use firstValueFrom instead
import type { TemplateDelegate as HandlebarsTemplateDelegate } from 'handlebars';
import fs from 'graceful-fs';
import nodemailer = require('nodemailer');
import { handlebarsCompile } from '@researchdatabox/sails-ng-common';

export namespace Services {
  /**
   *
   *
   * @author <a target='_' href='https://github.com/thomcuddihy'>Thom Cuddihy</a>
   *
   */
  export class Email {
    constructor(
      protected readonly input: {
        config: EmailNotificationConfig;
        log: ILogger;
        disabled?: boolean;
        templateContext: Record<string, unknown>;
        resolveHook(
          name: string
        ): (
          oid: string,
          record: Record<string, unknown>,
          options: unknown,
          user: Record<string, unknown>,
          response: Record<string, unknown>
        ) => unknown;
        retainFollowup(work: Promise<unknown>): void;
        runAcceptedWork?<T>(operation: () => Promise<T>): Promise<T>;
      }
    ) {}
    protected metTriggerCondition(...args: Parameters<typeof metTriggerCondition>): string {
      return metTriggerCondition(...args);
    }
    protected updateChronicle(
      info: Record<string, unknown>,
      errors: unknown[] = [],
      level: 'debug' | 'info' | 'warn' = 'debug'
    ): void {
      recordServiceChronicle(this.input.log, info, errors, level);
    }

    private compiledTemplates: Map<string, HandlebarsTemplateDelegate> = new Map();

    /**
     * Compile (and cache) a Handlebars template from its source string.
     * @param templateName The Handlebars template source.
     * @return The compiled template delegate.
     * @private
     */
    private getCompiledTemplate(templateName: string): HandlebarsTemplateDelegate {
      if (!this.compiledTemplates.has(templateName)) {
        const filePath = this.input.config.settings.templateDir + templateName + '.hbs';
        const source = fs.readFileSync(filePath, 'utf-8') || '';
        this.compiledTemplates.set(templateName, handlebarsCompile(source, { strict: true }));
      }
      return this.compiledTemplates.get(templateName)!;
    }

    /**
     * Simple API service to POST a message queue to Redbox.
     * Base email sending method.
     *
     * The email address properties are a nodemailer address object.
     * In practice this is a single string, so only the 'plain', 'formatted name',
     * and 'comma separated list' within a string should be used.
     * See: https://nodemailer.com/message/addresses/
     *
     * @param msgTo Email address(es) of recipients for 'to' field.
     * @param msgBody The message content in the format set by 'msgFormat'.
     * @param msgSubject The email subject.
     * @param msgFrom Email address of the sender.
     * @param msgFormat The body format, either 'html' or 'text'.
     * @param cc Email address(es) of recipients for 'cc' field.
     * @param bcc Email address(es) of recipients for 'bcc' field.
     * @param otherSendOptions Additional sending options.
     * @return A promise that evaluates to the result of sending the email.
     */
    public sendMessage(
      msgTo: string,
      msgBody: string,
      msgSubject: string = this.input.config.defaults.subject,
      msgFrom: string = this.input.config.defaults.from,
      msgFormat: string = this.input.config.defaults.format,
      cc: string = _.get(this.input.config.defaults, 'cc', ''),
      bcc: string = _.get(this.input.config.defaults, 'bcc', ''),
      otherSendOptions: Record<string, unknown> = _.get(this.input.config.defaults, 'otherSendOptions', {})
    ): Observable<{ success: boolean; msg: string }> {
      return from(this.sendMessageAsync(msgTo, msgBody, msgSubject, msgFrom, msgFormat, cc, bcc, otherSendOptions));
    }

    /**
     * Send an email asynchronously.
     *
     * The email address properties are a nodemailer address object.
     * In practice this is a single string, so only the 'plain', 'formatted name',
     * and 'comma separated list' within a string should be used.
     * See: https://nodemailer.com/message/addresses/
     *
     * @param msgTo Email address(es) of recipients for 'to' field.
     * @param msgBody The message content in the format set by 'msgFormat'.
     * @param msgSubject The email subject.
     * @param msgFrom Email address of the sender.
     * @param msgFormat The body format, either 'html' or 'text'.
     * @param cc Email address(es) of recipients for 'cc' field.
     * @param bcc Email address(es) of recipients for 'bcc' field.
     * @param otherSendOptions Additional sending options.
     * @return The result of sending the email.
     * @private
     */
    private async sendMessageAsync(
      msgTo: string,
      msgBody: string,
      msgSubject: string,
      msgFrom: string,
      msgFormat: string,
      cc: string,
      bcc: string,
      otherSendOptions: Record<string, unknown> = {}
    ): Promise<{ success: boolean; msg: string }> {
      if (!this.input.config.settings.enabled) {
        this.updateChronicle({ emailSendOutcome: 'disabled' });
        return {
          success: true,
          msg: 'Email services disabled.',
        };
      }
      this.updateChronicle({ emailSendOutcome: 'processing' });

      let transport;
      try {
        transport = nodemailer.createTransport(this.input.config.settings.serverOptions);
      } catch (err) {
        this.updateChronicle({ emailSendOutcome: 'transport-failed' }, [err]);
        return {
          success: false,
          msg: 'Failed to establish mail transport connection.',
        };
      }

      const message = _.merge({}, _.get(this.input.config.defaults, 'otherSendOptions', {}), otherSendOptions, {
        to: msgTo,
        subject: msgSubject,
        from: msgFrom,
        cc: cc,
        bcc: bcc,
      });

      message[msgFormat] = msgBody;
      const response = {
        success: false,
        msg: '',
      };
      this.updateChronicle({ emailFormat: msgFormat });
      try {
        const sendResult = await transport.sendMail(message);
        response.msg = `Email sent successfully. Message Id: ${sendResult.messageId}`;
        response.success = true;
        this.updateChronicle({ emailSendOutcome: 'sent' }, [], 'info');
      } catch (err) {
        response.msg = 'Email unable to be submitted';
        response.success = false;
        this.updateChronicle({ emailSendOutcome: 'failed' }, [err]);
      }

      return response;
    }

    /**
     * Build Email Body from a Handlebars Template.
     * Templates are defined in the selected email configuration.
     *
     * @param templateName The file name without extension.
     * @param data The variables to use when rendering the template.
     * @param res The response object. Will contain 'status', 'body', might contain 'ex'.
     * @return The response object with 'status', 'body', and maybe 'ex' set.
     */
    public async buildFromTemplateAsync(
      templateName: string,
      data: Record<string, unknown> = {},
      res: Record<string, unknown> = {}
    ) {
      try {
        const renderedTemplate = this.getCompiledTemplate(templateName)(data);

        res['status'] = 200;
        res['body'] = renderedTemplate;
        return res;
      } catch (err) {
        this.updateChronicle({ emailTemplate: templateName, emailTemplateOutcome: 'failed' }, [err]);
        res['status'] = 500;
        res['body'] = 'Templating error.';
        res['ex'] = err;
        return res;
      }
    }

    /**
     * Build Email Body from Template.
     * Templates are defined in the selected email configuration.
     *
     * @param template The file name without extension.
     * @param data The variables to use when rendering the template.
     * @return A promise that evaluates to the response object with 'status', 'body', and maybe 'ex' set.
     */
    public buildFromTemplate(
      template: string,
      data: Record<string, unknown> = {}
    ): Observable<Record<string, unknown>> {
      return from(this.buildFromTemplateAsync(template, data));
    }

    /**
     * Send Email from Template.
     * Templates are defined in the selected email configuration.
     *
     * Starts immediately, even when the returned Promise is ignored. Failures are
     * logged for legacy fire-and-forget callers and still reject the Promise.
     * Await or catch the returned Promise to handle failures in hooks/extensions.
     *
     * @param to Email address(es) of recipients for 'to' field.
     * @param subject The email subject.
     * @param template The file name without extension.
     * @param data The variables to use when rendering the template.
     * @return A Promise resolving to the sendMessage result after build and delivery
     * complete. Rejects on build/delivery errors, non-200 build status, or an
     * unsuccessful delivery result. Disabled email retains sendMessage's success result.
     */
    public sendTemplate(
      to: string,
      subject: string,
      template: string,
      data: Record<string, unknown>
    ): Promise<{ success: boolean; msg: string }> {
      const delivery = (async () => {
        const buildResult = await lastValueFrom(this.buildFromTemplate(template, data));
        if (buildResult['status'] !== 200) {
          throw (
            buildResult['ex'] ??
            new Error(`Unable to build email template '${template}' (status ${buildResult['status']}).`)
          );
        }

        const sendResult = await lastValueFrom(this.sendMessage(to, buildResult['body'] as string, subject));
        if (!sendResult.success) {
          throw new Error(sendResult.msg);
        }
        return sendResult;
      })();

      // Handle ignored returns without replacing the rejecting Promise callers receive.
      void delivery.catch(error => {
        this.updateChronicle({ emailTemplateDeliveryOutcome: 'failed' }, [error]);
      });
      return delivery;
    }

    /**
     * Render a Handlebars template from a string.
     * @param template The template string.
     * @param variables The variables to use when rendering the template.
     * @return The rendered template string.
     * @protected
     */
    public runTemplate(template: string, variables: Record<string, unknown>) {
      if (template && template.indexOf('{{') !== -1) {
        const compiled = handlebarsCompile(template, { strict: true });
        return compiled(variables);
      }
      return template;
    }

    /**
     * Send an email build from the given record data.
     *
     * @param oid The record identifier.
     * @param record The record data.
     * @param options The email options.
     * @param user The optional user.
     * @param response The optional response to return.
     * @return The response if provided or the record data.
     */
    public async sendRecordNotification(
      oid: string,
      record: Record<string, unknown>,
      options: Record<string, unknown>,
      user: Record<string, unknown>,
      response: Record<string, unknown>
    ) {
      this.updateChronicle({ emailRecordOid: oid, emailTemplate: options.template });
      const isSailsEmailConfigDisabled = String(this.input.disabled) === 'true';
      if (isSailsEmailConfigDisabled) {
        this.updateChronicle({ emailNotificationOutcome: 'disabled' });
        if (!_.isEmpty(response)) {
          options.returnType = 'response';
          return response;
        }
        return record;
      } else if (this.metTriggerCondition(oid, record, options, user) == 'true') {
        const variables = {
          imports: {
            record: record,
            oid: oid,
          },
          record: record,
          oid: oid,
        };
        this.updateChronicle({ emailNotificationOutcome: 'processing' });
        // send record notification
        const optionsEvaluated = this.evaluateProperties(options, {}, variables);

        if (!optionsEvaluated.toRendered) {
          const error = new Error('Invalid email address.');
          this.updateChronicle({ emailNotificationOutcome: 'invalid-recipient' }, [error]);
          throw error;
        }

        const templateRendered =
          optionsEvaluated.templateRendered ?? from(Promise.resolve({ status: 500, body: 'Templating error.' }));
        const buildResult: Record<string, unknown> = await firstValueFrom(templateRendered);

        if (buildResult['status'] != 200) {
          const error = new Error('Invalid email body.');
          this.updateChronicle({ emailNotificationOutcome: 'invalid-body' }, [error]);
          throw error;
        }
        const sendResult = await firstValueFrom(
          this.sendMessage(
            optionsEvaluated.toRendered,
            buildResult['body'] as string,
            optionsEvaluated.subjectRendered,
            optionsEvaluated.fromRendered,
            optionsEvaluated.formatRendered,
            optionsEvaluated.ccRendered,
            optionsEvaluated.bccRendered,
            _.get(options, 'otherSendOptions', {}) as Record<string, unknown>
          )
        );

        if (sendResult.success) {
          this.updateChronicle({ emailNotificationOutcome: 'sent' });
          const postSendHooks = _.get(options, 'onNotifySuccess', null);
          if (Array.isArray(postSendHooks)) {
            for (const postSendHook of postSendHooks) {
              const postSendHookFnName = _.get(postSendHook, 'function', null);
              if (typeof postSendHookFnName === 'string' && postSendHookFnName.length > 0) {
                this.updateChronicle({ emailNotificationHookOutcome: 'processing' });
                const postSendHookFn = this.input.resolveHook(postSendHookFnName);
                const postSendHookOpts = _.get(postSendHook, 'options', null);
                let synchronousFailure: { error: unknown } | undefined;
                const invoke = () => {
                  try {
                    return settleLegacyHookResult(postSendHookFn(oid, record, postSendHookOpts, user, response));
                  } catch (error) {
                    synchronousFailure = { error };
                    throw error;
                  }
                };
                const postSendHookResult = this.input.runAcceptedWork ? this.input.runAcceptedWork(invoke) : invoke();

                const outcome = postSendHookResult
                  .then(() => {
                    this.updateChronicle({ emailNotificationHookOutcome: 'success' });
                  })
                  .catch(error => {
                    this.updateChronicle({ emailNotificationHookOutcome: 'failure' }, [error]);
                  });
                this.input.retainFollowup(outcome);
                // Preserve the original synchronous callback failure boundary.
                if (synchronousFailure) throw synchronousFailure.error;
                await outcome;
              }
            }
          }
        }
        if (!_.isEmpty(response)) {
          options.returnType = 'response';
          return response;
        } else {
          return record;
        }
      } else {
        this.updateChronicle({ emailNotificationOutcome: 'condition-not-met' });
      }
      if (!_.isEmpty(response)) {
        options.returnType = 'response';
        return response;
      } else {
        return record;
      }
    }

    /**
     *
     * @param options
     * @param config
     * @param templateData
     */
    public evaluateProperties(
      options: Record<string, unknown>,
      config: Record<string, unknown> = {},
      templateData: Record<string, unknown> = {}
    ): {
      format: string;
      formatRendered: string;
      from: string;
      fromRendered: string;
      to: string;
      toRendered: string;
      cc: string;
      ccRendered: string;
      bcc: string;
      bccRendered: string;
      subject: string;
      subjectRendered: string;
      template: string | null;
      templateRendered: Observable<Record<string, unknown>> | null;
    } {
      let result = {
        format: '',
        formatRendered: '',
        from: '',
        fromRendered: '',
        to: '',
        toRendered: '',
        cc: '',
        ccRendered: '',
        bcc: '',
        bccRendered: '',
        subject: '',
        subjectRendered: '',
        template: null,
        templateRendered: null,
      };

      if (_.isNil(options)) {
        this.updateChronicle({ emailOptionsProvided: false });
        return result;
      }

      const mergedConfig = _.merge(
        {
          format: {
            names: ['msgFormat', 'format'],
            defaultKey: 'format',
          },
          from: {
            names: ['msgFrom', 'from'],
            defaultKey: 'from',
            templateFunc: this.runTemplate,
          },
          to: {
            names: ['msgTo', 'to'],
            templateFunc: this.runTemplate,
          },
          cc: {
            names: ['cc'],
            defaultKey: 'cc',
            templateFunc: this.runTemplate,
          },
          bcc: {
            names: ['bcc'],
            defaultKey: 'bcc',
            templateFunc: this.runTemplate,
          },
          subject: {
            names: ['subject'],
            defaultKey: 'subject',
            templatesKey: 'subject',
            templateFunc: this.runTemplate,
          },
          template: {
            names: ['template'],
            templateFunc: this.buildFromTemplate,
          },
        },
        config
      ) as Record<string, Record<string, unknown>>;

      // Add the sails config to the template data.
      templateData['sailsConfig'] = this.input.templateContext;

      // Get the template name first, so it is available for the other properties.
      let templateName = null;
      templateName = this.evaluatePropertyOptions(options, templateName, mergedConfig.template);
      templateName = this.evaluatePropertyDefault(templateName, mergedConfig.template);

      // Evaluate each property.
      for (const prop in mergedConfig) {
        const propConfig = mergedConfig[prop] as Record<string, unknown>;

        result = _.merge(result, this.evaluateProperty(options, prop, propConfig, templateData, templateName));
      }

      const fallbackTemplate = from(Promise.resolve({ status: 500, body: 'Templating error.' }));
      const templateRendered = !_.isNil(result.template)
        ? ((result.templateRendered as Observable<Record<string, unknown>> | null) ?? fallbackTemplate)
        : null;
      return {
        ...result,
        templateRendered,
      };
    }

    /**
     * Evaluate a property.
     *
     * @param options Object containing one of the keys in the property configuration.
     * @param prop The property name.
     * @param propConfig The property configuration.
     * @param templateData The template variables to render.
     * @param templateName The name of the template.
     * @return An object with the un-rendered property value with the property name as the key,
     *         and the rendered value with the property name + 'Rendered' as the key.
     * @private
     */
    private evaluateProperty(
      options: Record<string, unknown>,
      prop: string,
      propConfig: Record<string, unknown>,
      templateData: Record<string, unknown>,
      templateName: string | null
    ) {
      const result: Record<string, unknown> = {};
      let propValue = null;

      propValue = this.evaluatePropertyOptions(options, propValue, propConfig);
      propValue = this.evaluatePropertyTemplateConfig(prop, propValue, propConfig, templateName);
      propValue = this.evaluatePropertyDefault(propValue, propConfig);

      result[prop] = propValue;

      const propRendered = this.evaluatePropertyTemplate(propValue, propConfig, templateData);
      result[`${prop}Rendered`] = _.isNil(propRendered) ? propValue : propRendered;

      return result;
    }

    /**
     * Get the property value from the provided options.
     *
     * @param options Object containing one of the keys in the property configuration.
     * @param propValue The value of the property obtained from the provided options or defaults.
     * @param propConfig The property configuration.
     * @return The property value if it is in options, otherwise null.
     * @private
     */
    private evaluatePropertyOptions(
      options: Record<string, unknown>,
      propValue: string | null,
      propConfig: Record<string, unknown>
    ) {
      //
      const propNames = _.get(propConfig, 'names', []) as string[];
      if (!_.isNil(propNames)) {
        for (const propName of propNames) {
          propValue = _.get(options, propName, null) as string | null;
          if (!_.isNil(propValue)) {
            break;
          }
        }
      }

      return propValue;
    }

    /**
     * Get a property default value from the emailnotification defaults configuration.
     *
     * @param propValue The value of the property obtained from the provided options or defaults.
     * @param propConfig The property configuration.
     * @return The default value from the defaults configuration, or the property value.
     * @private
     */
    private evaluatePropertyDefault(propValue: string | null, propConfig: Record<string, unknown>) {
      const propDefaultKey = _.get(propConfig, 'defaultKey', null) as string | null;
      if (_.isNil(propValue) && !_.isNil(propDefaultKey)) {
        propValue = _.get(this.input.config.defaults, propDefaultKey, null) as string | null;
      }
      return propValue;
    }

    /**
     * Get a property default value from the emailnotification templates configuration.
     *
     * @param prop The property name.
     * @param propValue The value of the property obtained from the provided options or defaults.
     * @param propConfig The property configuration.
     * @param templateName The name of the template.
     * @return The default value from the templates configuration, or the property value.
     * @private
     */
    private evaluatePropertyTemplateConfig(
      prop: string,
      propValue: string | null,
      propConfig: Record<string, unknown>,
      templateName: string | null
    ) {
      const propTemplateConfigKey = _.get(propConfig, 'templatesKey', null);
      if (!_.isNil(propValue) || _.isNil(propTemplateConfigKey) || _.isNil(templateName)) {
        return propValue;
      }

      const templatesConfigItem = _.get(this.input.config.templates, templateName);
      if (!_.isNil(templatesConfigItem)) {
        propValue = _.get(templatesConfigItem, prop, null);
      }

      return propValue;
    }

    /**
     * Render the property using the template function.
     *
     * @param propValue The value of the property obtained from the provided options or defaults.
     * @param propConfig The property configuration.
     * @param templateData The template variables to render.
     * @return The result of rendering the template function with the data, or the property value if there is no template function.
     * @private
     */
    private evaluatePropertyTemplate(
      propValue: string | null,
      propConfig: Record<string, unknown>,
      templateData: Record<string, unknown>
    ) {
      const templateFunc = _.get(propConfig, 'templateFunc', null) as
        ((value: string | null, data: Record<string, unknown>) => unknown) | null;
      if (!_.isNil(propValue) && !_.isNil(templateFunc)) {
        // Handlebars reads the template context directly (record/oid are already
        // top-level keys), so no lodash-style 'imports' wrapping is required.
        const func = templateFunc.bind(this);
        return func(propValue, templateData);
      }
      return propValue;
    }
  }
}
